// Runs on himalayas.app — declaratively at page load, and injected on demand
// by background.js when a tab turns out to have no listener.
//
// The Himalayas counterpart of content.js and content-dice.js, answering the
// same messages (PING, START_STREAM, STOP_STREAM, ACCEPTED, FORGET,
// SCRAPE_DETAIL).
//
// Unlike the other boards, the list is not read off the page. Himalayas
// publishes a free search API (https://himalayas.app/api) whose results carry
// the whole description, so this script pages through that from inside the
// tab — same origin, so the tab's session gets it past the site's bot check —
// and each job arrives with its description already attached. background.js
// then has no page to open for it. The job page is still readable
// (SCRAPE_DETAIL) for a job that came without one.
//
// Himalayas asks API users to credit it and use its links unchanged: every
// job keeps its himalayas.app URL, and the panel shows the board it came from.

// Injected twice would mean two listeners and every job streamed twice.
if (!window.__himalayasFeedLoaded) {
  window.__himalayasFeedLoaded = true;
  main();
}

function main() {
  // ==========================================================================
  // The search API — the only thing to touch when Himalayas changes it.
  //
  //   GET /jobs/api/search?q=<title>&country=US&page=<n>
  //   -> { jobs: [{ title, companyName, companySlug, guid, applicationLink,
  //                 description (HTML), ... }], ... }
  //
  // 20 jobs a page; keep asking until a page comes back empty. Results can
  // shift between pages, so the dedupe key is the job's URL.
  //
  // Left in the API's own relevance order on purpose. The search matches
  // loosely, and sort=recent puts every new job holding any one of the words
  // first: for "data engineer", 33 of the first 160 had both words in the
  // title, against 159 of 160 by relevance.
  // ==========================================================================

  const API = "/jobs/api/search";
  const API_PARAMS = { country: "US" };
  // Blank in the panel: the same fallback background.js uses for the URL.
  const DEFAULT_SEARCH_TITLE = "data engineer";

  // --- the page --------------------------------------------------------------
  // Job pages are /companies/<company slug>/jobs/<job slug>. If the API does
  // not answer, the links to them on the list page stand in for it.
  const JOB_PATH = /^\/companies\/([^/]+)\/jobs\/[^/]+\/?$/;
  const JOB_LINK = 'a[href*="/companies/"][href*="/jobs/"]';
  const STRUCTURED_DATA = 'script[type="application/ld+json"]';

  // Keep in step with MAX_ITEMS in content.js, sidepanel.js and MAX_STORED in
  // background.js — how many new jobs a run collects.
  const MAX_ITEMS = 50;
  const MAX_CANDIDATES = 400;
  // One request at a time with a gap — the keyless allowance is shared with
  // every other caller.
  const PAGE_GAP_MS = 800;
  const MAX_PAGES = 20;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const textOf = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();

  // ==========================================================================
  // Reading one job
  // ==========================================================================

  function absolute(href, base = location.href) {
    try {
      return new URL(href, base).href;
    } catch {
      return null;
    }
  }

  // A himalayas.app job page, or null.
  function jobPage(href) {
    const url = href && absolute(href);
    if (!url) return null;
    const { hostname, pathname } = new URL(url);
    return hostname.endsWith("himalayas.app") && JOB_PATH.test(pathname) ? url : null;
  }

  // HTML from the API, read in an inert document so nothing in it loads or
  // runs. Shaped like a scraped block: one wrapping element.
  function descriptionOf(html) {
    if (!html) return null;
    const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
    const el = doc.body.firstElementChild;
    const text = textOf(el);
    return text ? { descriptionHtml: el.outerHTML, descriptionText: text } : null;
  }

  function readApiJob(item, index) {
    const title = String(item?.title || "").trim();
    if (!title) return null;

    const company = String(item.companyName || "").trim();
    // guid is the job page; the application link is kept unchanged otherwise.
    const href = jobPage(item.guid) || jobPage(item.applicationLink) || item.guid || item.applicationLink || null;

    return {
      index,
      source: "himalayas",
      title,
      company: company || null,
      href,
      // Read with the list, so background.js need not open the page.
      prefetched: descriptionOf(item.description),
      staleTitleClass: false,
      staleCompanyClass: false,
      key: href || `${title}␟${company}`,
      foundAt: new Date().toISOString()
    };
  }

  // The page fallback: a link's text for the title, its company slug for the
  // company. Flagged stale, so the panel shows the API was not used.
  function readLink(link, index) {
    const href = jobPage(link.getAttribute("href"));
    const title = textOf(link);
    if (!href || !title) return null;

    const slug = JOB_PATH.exec(new URL(href).pathname)[1];
    const company = slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

    return {
      index,
      source: "himalayas",
      title,
      company,
      href,
      prefetched: null,
      staleTitleClass: true,
      staleCompanyClass: true,
      key: href,
      foundAt: new Date().toISOString()
    };
  }

  // ==========================================================================
  // Streaming state
  // ==========================================================================

  const found = new Map(); // key -> job, this tab's dedupe
  const considered = new Set(); // every API result seen, kept or not
  let streaming = false;
  let harvesting = false;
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
        signedOut: false, // the search API needs no account
        ...extra
      }
    });
  }

  function add(job) {
    if (!job || found.has(job.key)) return false;
    found.set(job.key, job);
    post({ type: "JOB_FOUND", job });
    return true;
  }

  function scanLinks() {
    let fresh = 0;
    for (const link of document.querySelectorAll(JOB_LINK)) {
      if (found.size >= MAX_CANDIDATES) break;
      if (add(readLink(link, found.size + 1))) fresh++;
    }
    if (fresh) status();
    return fresh;
  }

  // ==========================================================================
  // Pages of the search API
  //
  // The first page always; the rest only with auto-scroll on, as on the other
  // boards. It stops once enough new jobs have been accepted, on an empty or
  // all-seen page, or when the API refuses (429 when the shared allowance is
  // spent) — keeping what was found.
  // ==========================================================================

  // The search matches loosely even by relevance ("Staff Data Analyst, Engine
  // X" for "data engineer"), so its results are held to the typed title too:
  // the words in order, each a whole word, with at most one other word between
  // two of them; the last may run on. The same function as in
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

  // The typed title, else the slug of a /jobs/…/<title> list page, else the
  // default.
  function searchQuery(options) {
    const typed = String(options.searchTitle || "").trim();
    if (typed) return typed;
    const slug = location.pathname.match(/^\/jobs\/(?:.*\/)?([a-z0-9-]+)\/?$/)?.[1];
    return slug ? slug.replace(/-/g, " ") : DEFAULT_SEARCH_TITLE;
  }

  function apiUrl(q, page) {
    const params = new URLSearchParams({ q, ...API_PARAMS, page: String(page) });
    return `${API}?${params.toString()}`;
  }

  // The jobs on one page, or null when the API did not answer with any.
  async function fetchPage(q, page) {
    try {
      const res = await fetch(apiUrl(q, page), {
        credentials: "include",
        headers: { Accept: "application/json" }
      });
      if (!res.ok) return null;
      const data = await res.json();
      return Array.isArray(data?.jobs) ? data.jobs : Array.isArray(data) ? data : null;
    } catch {
      return null; // offline, blocked, or not JSON
    }
  }

  async function harvest(options) {
    if (harvesting) return;
    harvesting = true;
    status();

    const q = searchQuery(options);
    const matches = titleMatcher(q);
    const pages = options.autoScroll === false ? 1 : MAX_PAGES;

    try {
      for (
        let page = 1;
        page <= pages && streaming && accepted < MAX_ITEMS && found.size < MAX_CANDIDATES;
        page++
      ) {
        if (page > 1) await sleep(PAGE_GAP_MS);
        // ACCEPTED often lands during the gap; no request once the run is full.
        if (!streaming || accepted >= MAX_ITEMS) break;

        const items = await fetchPage(q, page);
        if (!items) {
          // Nothing from the API at all: read the page instead.
          if (page === 1) scanLinks();
          break;
        }

        // A page is new if any job on it is, kept or not: a page of jobs that
        // only miss the title is no reason to stop.
        let fresh = 0;
        for (const item of items) {
          if (found.size >= MAX_CANDIDATES) break;
          const id = item?.guid || item?.applicationLink || `${item?.title}␟${item?.companyName}`;
          if (considered.has(id)) continue;
          considered.add(id);
          fresh++;
          if (matches(item?.title)) add(readApiJob(item, found.size + 1));
        }
        if (!fresh) break;
        status({ page });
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

    streaming = true;
    status({ started: true });
    harvest(options);
    return { ok: true, total: found.size, url: location.href };
  }

  function teardown() {
    streaming = false;
  }

  function stop() {
    teardown();
    status({ stopped: true });
    return { ok: true, total: found.size };
  }

  // ==========================================================================
  // Job page
  //
  // Only reached for a job that came without a description. No LinkedIn
  // origin check, as on Dice: postings are Himalayas' own pages.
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

  // The JobPosting's description from the page's structured data.
  function structuredDescription() {
    for (const script of document.querySelectorAll(STRUCTURED_DATA)) {
      try {
        const data = JSON.parse(script.textContent);
        const posting = [data, ...(data?.["@graph"] || [])].flat().find((d) => d?.["@type"] === "JobPosting");
        const description = descriptionOf(posting?.description);
        if (description) return description;
      } catch {
        // not JSON, or not a posting — try the next one
      }
    }
    return null;
  }

  async function scrapeDetail() {
    const ready = await waitForAny([STRUCTURED_DATA]);
    const description = structuredDescription();

    return {
      ok: true,
      url: location.href,
      ready,
      isLinkedIn: false,
      originHref: null,
      originText: null,
      descriptionHtml: description?.descriptionHtml ?? null,
      descriptionText: description?.descriptionText ?? null,
      descriptionFound: !!description,
      staleDetailClass: false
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
        considered.clear();
        accepted = 0;
        sendResponse({ ok: true });
        return false;

      default:
        return false;
    }
  });
}
