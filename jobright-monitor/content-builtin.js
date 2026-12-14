// Runs on builtin.com — declaratively at page load, and injected on demand by
// background.js when a tab turns out to have no listener.
//
// The Built In counterpart of content.js and content-dice.js, answering the
// same messages (PING, START_STREAM, STOP_STREAM, ACCEPTED, FORGET,
// SCRAPE_DETAIL). On the search page it streams every job card to the side
// panel; on a job page it reads the description.

// Injected twice would mean two listeners and every job streamed twice.
if (!window.__builtinFeedLoaded) {
  window.__builtinFeedLoaded = true;
  main();
}

function main() {
  // ==========================================================================
  // Selectors — the only thing to touch when Built In ships a rebuild.
  //
  // A card is [data-id="job-card"] (its id is job-card-<job id>). Inside it:
  //   title   — the text of a[data-id="job-card-title"]
  //   company — the text of [data-id="company-title"]
  //   link    — the title link's href, /job/<slug>/<job id>
  // The data-id attributes are what Built In's own tracking hangs off, so
  // they are steadier than the utility classes around them.
  // ==========================================================================

  const CARD = '[data-id="job-card"]';
  const TITLE_LINK = 'a[data-id="job-card-title"]';
  const COMPANY = '[data-id="company-title"]';
  // "Go to page 41" — the highest one is the last page.
  const PAGE_LINK = 'a[aria-label^="Go to page" i]';

  // --- the job page ----------------------------------------------------------
  // The description is #job-post-body-<job id>. The page's JobPosting
  // structured data holds the same description and stands in if it is gone.
  const DESCRIPTION = '[id^="job-post-body-"]';
  const STRUCTURED_DATA = 'script[type="application/ld+json"]';
  // The work type ("Remote", "Remote or Hybrid", "In-Office or Remote") sits
  // beside this icon, on the card and in the posting's header. The posting's
  // is the first on its page; the related jobs below carry their own.
  const WORKPLACE_ICON = '[class*="fa-house-building"]';

  // Keep in step with MAX_ITEMS in content.js, sidepanel.js and MAX_STORED in
  // background.js — how many new jobs a run collects.
  const MAX_ITEMS = 50;
  const MAX_CANDIDATES = 400;
  // Search pages after the first are fetched rather than navigated to, one at
  // a time with a gap — this is someone's site.
  const PAGE_GAP_MS = 800;
  const MAX_PAGES = 20;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const textOf = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();

  // ==========================================================================
  // Reading one card
  // ==========================================================================

  function absolute(href, base = location.href) {
    try {
      return new URL(href, base).href;
    } catch {
      return null;
    }
  }

  function readCard(card, index) {
    const link = card.querySelector(TITLE_LINK);
    const title = textOf(link);
    if (!title) return null; // not a job card

    const company = textOf(card.querySelector(COMPANY));
    const href = absolute(link.getAttribute("href"));

    return {
      index,
      source: "builtin",
      title,
      company: company || null,
      href,
      staleTitleClass: false,
      staleCompanyClass: false,
      // The work type beside the house icon: "Remote", "Remote or Hybrid",
      // "In-Office or Remote". Built In's remote search lists all three; the
      // worker keeps only plain remote.
      workplace: BidbotWorkplace.labelsIn(card),
      key: href || `${title}␟${company}`,
      foundAt: new Date().toISOString()
    };
  }

  // ==========================================================================
  // Streaming state
  // ==========================================================================

  const found = new Map(); // key -> job, this tab's dedupe
  let observer = null;
  let streaming = false;
  let harvesting = false;
  let scanTimer = null;
  let contextLost = false;
  let accepted = 0; // survivors of the collector's filter, per ACCEPTED

  // Fire-and-forget; a throw means this script outlived an extension reload.
  function post(message) {
    if (contextLost) return;
    try {
      chrome.runtime.sendMessage(message).catch(() => {});
    } catch {
      contextLost = true;
      teardown();
    }
  }

  function status(extra = {}) {
    post({
      type: "FEED_STATUS",
      status: {
        // A bot check or sign-in wall instead of results (pagecheck.js).
        blocked: globalThis.BidbotPageCheck?.blocked() ?? null,
        streaming,
        harvesting,
        total: found.size,
        accepted,
        limit: MAX_ITEMS,
        atLimit: accepted >= MAX_ITEMS,
        url: location.href,
        onRecommendPage: location.pathname.startsWith("/jobs"),
        signedOut: false, // Built In search works signed out
        ...extra
      }
    });
  }

  // One pass over a document — the live page, or a fetched later page.
  function scan(root = document) {
    let fresh = 0;
    for (const card of root.querySelectorAll(CARD)) {
      if (found.size >= MAX_CANDIDATES) break;
      const job = readCard(card, found.size + 1);
      if (!job || found.has(job.key)) continue;
      found.set(job.key, job);
      fresh++;
      post({ type: "JOB_FOUND", job });
    }
    if (fresh) status();
    return fresh;
  }

  function scheduleScan(delay = 150) {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => scan(), delay);
  }

  // ==========================================================================
  // Later pages
  //
  // Built In pages its results (?page=2, 3, …, 25 a page) and renders each
  // page on the server, so — as on Dice — the next pages are fetched and read
  // without leaving the one on screen. It stops once enough new jobs have
  // been accepted, at the last page, or on a page with no new cards.
  // ==========================================================================

  function pageCount() {
    const current = Number(new URL(location.href).searchParams.get("page")) || 1;
    let total = current;
    for (const a of document.querySelectorAll(PAGE_LINK)) {
      const n = Number(/(\d+)\s*$/.exec(a.getAttribute("aria-label") || "")?.[1]);
      if (n > total) total = n;
    }
    return { current, total };
  }

  function pageUrl(n) {
    const url = new URL(location.href);
    url.searchParams.set("page", String(n));
    return url.href;
  }

  async function harvest() {
    if (harvesting) return;
    harvesting = true;
    status();

    try {
      const { current, total } = pageCount();
      const last = Math.min(total, current + MAX_PAGES - 1);
      for (
        let n = current + 1;
        n <= last && streaming && accepted < MAX_ITEMS && found.size < MAX_CANDIDATES;
        n++
      ) {
        await sleep(PAGE_GAP_MS);
        if (!streaming) break;
        let doc;
        try {
          const res = await fetch(pageUrl(n), { credentials: "include" });
          if (!res.ok) break;
          doc = new DOMParser().parseFromString(await res.text(), "text/html");
        } catch {
          break; // offline or blocked — keep what was found
        }
        if (!scan(doc)) break;
        status({ page: n, pages: total });
      }
    } finally {
      harvesting = false;
      status({ harvestComplete: true });
    }
  }

  // ==========================================================================
  // Start / stop
  // ==========================================================================

  function start(options = {}) {
    // A bot check or sign-in wall: say so and read nothing. Nothing on the
    // page is clicked or scrolled — it is the person's to pass.
    const wall = globalThis.BidbotPageCheck?.blocked();
    if (wall) {
      status({ harvestComplete: true });
      return { ok: true, total: found.size, url: location.href, blocked: wall };
    }

    const { autoScroll = true } = options;

    if (!streaming) {
      streaming = true;
      observer = new MutationObserver(() => scheduleScan());
      observer.observe(document.body, { childList: true, subtree: true });
    }

    scan();
    status({ started: true });
    if (autoScroll) harvest();

    return { ok: true, total: found.size, url: location.href };
  }

  function teardown() {
    streaming = false;
    observer?.disconnect();
    observer = null;
    clearTimeout(scanTimer);
  }

  function stop() {
    teardown();
    status({ stopped: true });
    return { ok: true, total: found.size };
  }

  // ==========================================================================
  // Job page
  //
  // No LinkedIn origin check, as on Dice: postings are Built In's own pages.
  // ==========================================================================

  function waitForAny(selectors, timeoutMs = 15000) {
    const hit = () => selectors.some((s) => document.querySelector(s));
    if (hit()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const obs = new MutationObserver(() => {
        if (!hit()) return;
        obs.disconnect();
        clearTimeout(timer);
        resolve(true);
      });
      obs.observe(document.body, { childList: true, subtree: true });
      const timer = setTimeout(() => {
        obs.disconnect();
        resolve(false);
      }, timeoutMs);
    });
  }

  // This page's own description block. The job id at the end of the path
  // picks it out, in case a related-jobs widget ever carries one too.
  function descriptionBlock() {
    const id = /\/(\d+)\/?$/.exec(location.pathname)?.[1];
    return (id && document.getElementById(`job-post-body-${id}`)) || document.querySelector(DESCRIPTION);
  }

  // The JobPosting's description (HTML) from the structured data, as an
  // element — parsed into an inert document, so nothing in it loads or runs.
  function structuredDescription() {
    for (const script of document.querySelectorAll(STRUCTURED_DATA)) {
      try {
        const data = JSON.parse(script.textContent);
        const posting = [data, ...(data?.["@graph"] || [])].flat().find((d) => d?.["@type"] === "JobPosting");
        if (!posting?.description) continue;
        const doc = new DOMParser().parseFromString(`<div>${posting.description}</div>`, "text/html");
        return doc.body.firstElementChild;
      } catch {
        // not JSON, or not a posting — try the next one
      }
    }
    return null;
  }

  async function scrapeDetail() {
    const ready = await waitForAny([DESCRIPTION, STRUCTURED_DATA]);
    const block = descriptionBlock();
    const el = block ? block.cloneNode(true) : structuredDescription();

    return {
      ok: true,
      url: location.href,
      ready,
      isLinkedIn: false,
      originHref: null,
      originText: null,
      descriptionHtml: el ? el.outerHTML : null,
      descriptionText: el ? textOf(el) : null,
      descriptionFound: !!el,
      workplace: [
        ...BidbotWorkplace.labelNear(document.querySelector(WORKPLACE_ICON)),
        ...BidbotWorkplace.structured()
      ],
      staleDetailClass: !block && !!el
    };
  }

  // ==========================================================================

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg?.type) {
      case "SCRAPE_DETAIL":
        scrapeDetail().then(sendResponse, (err) =>
          sendResponse({ ok: false, error: err?.message || String(err) })
        );
        return true;

      case "PING":
        sendResponse({ ok: true, url: location.href, streaming, total: found.size, blocked: globalThis.BidbotPageCheck?.blocked() ?? null });
        return false;

      case "START_STREAM":
        sendResponse(start(msg.options));
        return false;

      case "STOP_STREAM":
        sendResponse(stop());
        return false;

      case "ACCEPTED":
        accepted = Number(msg.count) || 0;
        sendResponse({ ok: true });
        return false;

      case "FORGET":
        found.clear();
        accepted = 0;
        sendResponse({ ok: true });
        return false;

      default:
        return false;
    }
  });
}
