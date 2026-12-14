// Runs on jobgether.com — declaratively at page load, and injected on demand
// by background.js when a tab turns out to have no listener.
//
// The Jobgether counterpart of content.js and content-dice.js, answering the
// same messages (PING, START_STREAM, STOP_STREAM, ACCEPTED, FORGET,
// SCRAPE_DETAIL). On the search page it streams every job card to the side
// panel; on an offer page it reads the description.
//
// Jobgether lists remote jobs only, so there is no remote filter to set — the
// search is narrowed to jobs open from the United States instead.

// Injected twice would mean two listeners and every job streamed twice.
if (!window.__jobgetherFeedLoaded) {
  window.__jobgetherFeedLoaded = true;
  main();
}

function main() {
  // ==========================================================================
  // Selectors — the only thing to touch when Jobgether ships a rebuild.
  //
  // The list is server-rendered utility classes with no data-* hooks on the
  // cards, so a card is found from its title link instead:
  //   link    — a[href^="/offer/"], /offer/<24-hex id>-<slug>; its text (and
  //             its title attribute) is the job title
  //   card    — the nearest .group ancestor of that link, the bordered box
  //   company — the card's ?company= link; the logo's alt stands in
  // ==========================================================================

  const TITLE_LINK = 'a[href^="/offer/"]';
  const CARD = ".group";
  const COMPANY = 'a[href*="company="]';
  const LOGO = "img[alt]";
  // The numbered pager: a[data-page="N"], href /search-offers/N?….
  const PAGE_LINK = "a[data-page]";

  // --- the offer page --------------------------------------------------------
  // The JobPosting structured data holds exactly this offer's description;
  // the page also renders similar offers, each with a [data-role="text"] of
  // its own, so the markup is only the fallback and the first one is taken.
  const STRUCTURED_DATA = 'script[type="application/ld+json"]';
  const DESCRIPTION = '[data-role="text"]';

  // Keep in step with MAX_ITEMS in content.js, sidepanel.js and MAX_STORED in
  // background.js — how many new jobs a run collects.
  const MAX_ITEMS = 50;
  const MAX_CANDIDATES = 400;
  // Search pages after the first are fetched rather than navigated to, one at
  // a time with a gap — this is someone's site. Signed out, Jobgether serves
  // ten pages of 50.
  const PAGE_GAP_MS = 800;
  const MAX_PAGES = 10;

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

  function readCard(link, index) {
    const title = textOf(link) || (link.getAttribute("title") || "").trim();
    if (!title) return null;

    const card = link.closest(CARD) || link.parentElement;
    const company = textOf(card?.querySelector(COMPANY)) || (card?.querySelector(LOGO)?.getAttribute("alt") || "").trim();
    // Absolute against the site, not the page: a fetched later page is parsed
    // with no base of its own.
    const href = absolute(link.getAttribute("href"), location.origin);

    return {
      index,
      source: "jobgether",
      title,
      company: company || null,
      href,
      staleTitleClass: false,
      // The company link is gone and only the logo's alt text was there.
      staleCompanyClass: !card?.querySelector(COMPANY) && !!company,
      // Any work-type label on the card; the worker drops hybrid and on-site.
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
        onRecommendPage: location.pathname.startsWith("/search-offers"),
        signedOut: false, // search works signed out
        ...extra
      }
    });
  }

  // Jobgether's search matches loosely ("Senior Staff Engineer, Product
  // Marketing" for "data engineer"), so cards are held to the searched title
  // too: the words in order, each a whole word, with at most one other word
  // between two of them; the last may run on. The same function as in
  // content-greenhouse.js, which has more examples. Keep them equal.
  function titleMatcher(search) {
    const words = String(search || "")
      .toLowerCase()
      .split(/[^a-z0-9+#]+/)
      .filter(Boolean)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const re = new RegExp(`(?:^|[^a-z0-9])${words.join("(?:[^a-z0-9]+[a-z0-9]+)?[^a-z0-9]+")}`, "i");
    return (title) => re.test(String(title || ""));
  }

  // The search is the page's own ?keyword=; a page without one takes every card.
  const searched = new URL(location.href).searchParams.get("keyword");
  const matches = searched ? titleMatcher(searched) : () => true;

  // One pass over a document — the live page, or a fetched later page. A card
  // that misses the title is still seen, so a page of them is not "nothing
  // new"; it just is not streamed.
  function scan(root = document) {
    let fresh = 0;
    for (const link of root.querySelectorAll(TITLE_LINK)) {
      if (found.size >= MAX_CANDIDATES) break;
      const job = readCard(link, found.size + 1);
      if (!job || found.has(job.key)) continue;
      found.set(job.key, job);
      fresh++;
      if (matches(job.title)) post({ type: "JOB_FOUND", job });
    }
    if (fresh) status();
    return fresh;
  }

  function scheduleScan(delay = 150) {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => scan(), delay);
  }

  // ==========================================================================
  // Pages
  //
  // Jobgether pages its results as /search-offers/2, /3, … with the search
  // kept in the query, and renders each on the server with 50 cards and the
  // numbered pager. In the browser its own script then redraws the list with
  // only the first 20 and no pager at all, so the page on screen says nothing
  // about what else there is. Every page is therefore fetched and read as the
  // server sent it — the one on screen first, for the 30 cards the redraw
  // dropped — and the pager is read from those. It stops once enough new jobs
  // have been accepted, at the last page, or on a later page with no new
  // cards.
  // ==========================================================================

  const currentPage = () => Number(/^\/search-offers\/(\d+)/.exec(location.pathname)?.[1]) || 1;

  // The highest page the pager in `root` links to, or 0 with no pager.
  function lastPage(root) {
    let last = 0;
    for (const a of root.querySelectorAll(PAGE_LINK)) {
      const n = Number(a.getAttribute("data-page"));
      if (n > last) last = n;
    }
    return last;
  }

  function pageUrl(n) {
    if (n === currentPage()) return location.href;
    const url = new URL(location.href);
    url.pathname = `/search-offers/${n}`;
    return url.href;
  }

  async function harvest() {
    if (harvesting) return;
    harvesting = true;
    status();

    try {
      const current = currentPage();
      let total = Math.max(current, lastPage(document));
      for (
        let n = current;
        n <= Math.min(total, MAX_PAGES) && streaming && accepted < MAX_ITEMS && found.size < MAX_CANDIDATES;
        n++
      ) {
        if (n > current) await sleep(PAGE_GAP_MS);
        if (!streaming) break;
        let doc;
        try {
          const res = await fetch(pageUrl(n), { credentials: "include" });
          if (!res.ok) break;
          doc = new DOMParser().parseFromString(await res.text(), "text/html");
        } catch {
          break; // offline or blocked — keep what was found
        }
        total = Math.max(total, lastPage(doc));
        // The page on screen may well hold nothing new — the redraw already
        // showed its first 20 — so only a later page ends the run that way.
        if (!scan(doc) && n > current) break;
        status({ page: n, pages: Math.min(total, MAX_PAGES) });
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
  // Offer page
  //
  // No LinkedIn origin check, as on Dice: offers are Jobgether's own pages.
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
    const ready = await waitForAny([STRUCTURED_DATA, DESCRIPTION]);
    const structured = structuredDescription();
    const block = structured ? null : document.querySelector(DESCRIPTION);
    const el = structured || block?.cloneNode(true) || null;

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
      // jobLocationType TELECOMMUTE in the posting's structured data.
      workplace: BidbotWorkplace.structured(),
      // The structured data was missing and the markup had to stand in.
      staleDetailClass: !structured && !!el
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
