// The part every EU board's content script shares — and the boards that serve
// both markets the same way (Working Nomads, CodeMind Jobs). Loaded first,
// then one small adapter file per board (content-bestjobs.js, content-hipo.js,
// …) that calls BidbotEuKit.run(adapter) — the manifest and background.js
// inject the two together.
//
// It answers the same messages as the US scripts (PING, START_STREAM,
// STOP_STREAM, ACCEPTED, FORGET, SCRAPE_DETAIL) and streams JOB_FOUND, so
// background.js treats an EU board exactly like a US one. What a board adds is
// only what differs from site to site:
//
//   key, name        the SOURCES key in background.js, and a display name
//   isListPage()     whether this tab is the board's results page
//   pages(ctx)       an async generator yielding, page by page, arrays of
//                    { title, company, href, location, workplace } — from the
//                    site's API, from fetched result pages, or from the live
//                    page. `workplace` is what the board says about where the
//                    work is done ("remote", "hybrid", "office", a card's
//                    "Remote" tag), when it says anything
//   detail           { selectors: [...], embedded: () => html,
//                      workplace: () => labels } — where the description
//                    sits on a posting page, and where its work type does.
//                    A selector may be a function returning the element, for
//                    a page with no stable class to select it by; `dense:
//                    false` turns off the last fallback, for a page where the
//                    densest block is never the posting
//   maxPages         optional: how many result pages a run may read, for a
//                    board whose pages are small (MAX_PAGES otherwise)
//
// Only remote jobs are wanted: each board's search asks for them where it can,
// and the worker drops a card or posting that says hybrid or on-site
// (workplace.js, loaded before this file).
//
// The kit owns everything else: the limits, the title match, the paging loop,
// and reading a description with fallbacks when a board's markup moves.

(() => {
  if (globalThis.BidbotEuKit) return;

  // Keep in step with MAX_ITEMS in content.js, sidepanel.js and MAX_STORED in
  // background.js — how many new jobs a run collects.
  const MAX_ITEMS = 50;
  const MAX_CANDIDATES = 400;
  const MAX_PAGES = 20;
  // A results page is requested one at a time with a gap — this is someone's
  // site.
  const PAGE_GAP_MS = 800;
  // Results are in relevance order: three pages in a row with no matching
  // title means the rest are not about this search either.
  const MAX_DRY_PAGES = 3;
  // Blank in the panel: the same fallback background.js uses.
  const DEFAULT_SEARCH_TITLE = "data engineer";

  // A posting page: how long to wait for a description, how short one can be
  // and still count, and how long a page gets to render before its densest
  // text block is accepted as the description (before that, a client-rendered
  // page would hand over its navigation and footer).
  const DETAIL_WAIT_MS = 15000;
  const DETAIL_POLL_MS = 500;
  const DENSE_AFTER_MS = 5000;
  const MIN_DESCRIPTION = 200;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const textOf = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();

  function absolute(href, base = location.href) {
    if (!href) return null;
    try {
      return new URL(href, base).href;
    } catch {
      return null;
    }
  }

  // "Full-Stack Developer (Node.js)" -> "full-stack-developer-node-js".
  const slug = (text, fallback = "data-engineer") =>
    String(text || "")
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || fallback;

  // The words of the search, in order, each a whole word, with at most one
  // other word between two of them; the last may run on. "data engineer"
  // takes "Senior Data Engineer" and "Data Engineering Lead" but not "Data
  // Center Technician". The same rule as content-greenhouse.js and
  // content-himalayas.js.
  function titleMatcher(search) {
    const words = String(search || "")
      .toLowerCase()
      .split(/[^a-z0-9+#]+/)
      .filter(Boolean)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    if (!words.length) return () => true;
    const re = new RegExp(`(?:^|[^a-z0-9])${words.join("(?:[^a-z0-9]+[a-z0-9]+)?[^a-z0-9]+")}`, "i");
    return (title) =>
      re.test(
        String(title || "")
          .normalize("NFKD")
          .replace(/\p{M}/gu, "")
      );
  }

  // Requests for adapters. Same origin as the tab, so the user's session and
  // the site's own bot checks apply as they do to the user's browsing. Never
  // throws: a page that cannot be read ends that board's paging.
  async function getJson(url) {
    try {
      const res = await fetch(url, { credentials: "include", headers: { Accept: "application/json" } });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  async function getDocument(url) {
    try {
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) return null;
      return new DOMParser().parseFromString(await res.text(), "text/html");
    } catch {
      return null;
    }
  }

  // ==========================================================================
  // Reading a description
  // ==========================================================================

  // HTML as an element, parsed into an inert document so nothing in it loads
  // or runs.
  function fragment(html) {
    if (!html) return null;
    // A whole document, so the wrapper lands in <body> whatever the parser.
    const doc = new DOMParser().parseFromString(
      `<!DOCTYPE html><html><head></head><body><div>${html}</div></body></html>`,
      "text/html"
    );
    return doc.body?.firstElementChild || null;
  }

  // The JobPosting description from the page's structured data. Some sites
  // write raw newlines inside the JSON strings, which JSON.parse refuses, so a
  // second try flattens control characters first.
  function structuredDescription(doc = document) {
    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      let data = null;
      for (const text of [script.textContent, script.textContent.replace(/[\u0000-\u001f]+/g, " ")]) {
        try {
          data = JSON.parse(text);
          break;
        } catch {
          // try the flattened text, then the next script
        }
      }
      if (!data) continue;
      const items = [data, ...(data?.["@graph"] || [])].flat();
      const posting = items.find((d) => [].concat(d?.["@type"]).includes("JobPosting"));
      if (posting?.description) return fragment(posting.description);
    }
    return null;
  }

  // The element holding the most paragraph and list text — what a reader view
  // would pick. Each <p>/<li> credits its parent fully, its grandparent half
  // and the next level a quarter, so the block that directly holds the text
  // wins over the page wrapping it.
  function densestBlock(doc = document) {
    const scores = new Map();
    const furniture = "nav, header, footer, aside, form, [role='navigation'], [role='banner'], [role='contentinfo']";
    for (const el of doc.querySelectorAll("p, li")) {
      if (el.closest(furniture)) continue;
      const n = textOf(el).length;
      if (n < 20) continue;
      let parent = el.parentElement;
      for (let depth = 0, weight = 1; parent && depth < 3; depth++, weight /= 2, parent = parent.parentElement) {
        if (parent === doc.body || parent === doc.documentElement) break;
        scores.set(parent, (scores.get(parent) || 0) + n * weight);
      }
    }
    let best = null;
    let bestScore = 0;
    for (const [el, score] of scores) {
      if (score > bestScore) {
        best = el;
        bestScore = score;
      }
    }
    return best;
  }

  const longEnough = (el) => !!el && textOf(el).length >= MIN_DESCRIPTION;

  // Where the description is, best source first: the board's own block, the
  // structured data, the page data the board embeds, and last the densest
  // block — which only counts once the page has had time to render.
  function findDescription(adapter, waitedMs) {
    for (const selector of adapter.detail?.selectors || []) {
      let el = null;
      try {
        el = typeof selector === "function" ? selector() : document.querySelector(selector);
      } catch {
        el = null;
      }
      if (longEnough(el)) return { el: el.cloneNode(true), via: "primary" };
    }
    const structured = structuredDescription();
    if (longEnough(structured)) return { el: structured, via: "structured" };

    let embedded = null;
    try {
      embedded = fragment(adapter.detail?.embedded?.());
    } catch {
      embedded = null;
    }
    if (longEnough(embedded)) return { el: embedded, via: "embedded" };

    if (waitedMs >= DENSE_AFTER_MS && adapter.detail?.dense !== false) {
      const dense = densestBlock();
      if (longEnough(dense)) return { el: dense.cloneNode(true), via: "dense" };
    }
    return null;
  }

  // ==========================================================================
  // One board
  // ==========================================================================

  function run(adapter) {
    // Injected twice would mean two listeners and every job streamed twice.
    const flag = `__bidbotEu_${adapter.key}`;
    if (window[flag]) return;
    window[flag] = true;

    const found = new Map(); // key -> job streamed from this tab
    const seen = new Set(); // every card read, matching or not
    let streaming = false;
    let harvesting = false;
    let contextLost = false;
    let accepted = 0; // survivors of the collector's filter, per ACCEPTED
    // The market this run bids in, from the profile (background.js). Every
    // EU board is EU's; a board serving both is whichever the profile is.
    let region = "EU";
    const maxPages = adapter.maxPages || MAX_PAGES;

    // Fire-and-forget; a throw means this script outlived an extension reload.
    function post(message) {
      if (contextLost) return;
      try {
        chrome.runtime.sendMessage(message).catch(() => {});
      } catch {
        contextLost = true;
        streaming = false;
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
          onRecommendPage: adapter.isListPage ? adapter.isListPage() : true,
          signedOut: false, // every EU board searches signed out
          ...extra
        }
      });
    }

    const active = () => streaming && accepted < MAX_ITEMS && found.size < MAX_CANDIDATES;

    function toJob(card) {
      const title = String(card?.title || "").replace(/\s+/g, " ").trim();
      const href = card?.href || null;
      // A card with no link can never be visited, so it is not a job here.
      if (!title || !href) return null;
      const company = String(card.company || "").replace(/\s+/g, " ").trim();
      return {
        index: found.size + 1,
        source: adapter.key,
        region,
        title,
        company: company || null,
        href,
        location: card.location ? String(card.location).trim() : null,
        workplace: [].concat(card.workplace || []).map((w) => String(w).trim()).filter(Boolean),
        staleTitleClass: false,
        staleCompanyClass: false,
        key: href,
        foundAt: new Date().toISOString()
      };
    }

    async function harvest(options) {
      if (harvesting) return;
      harvesting = true;
      status();

      const search = String(options.searchTitle || "").trim() || DEFAULT_SEARCH_TITLE;
      const matches = titleMatcher(search);
      region = options.region === "US" ? "US" : "EU";
      const ctx = {
        search,
        // The country this profile bids in, when it sets one (country.js).
        // A board organised by country opens the right list with it; the
        // per-job rule in the worker still decides every card either way.
        country: String(options.country || "").trim(),
        // The profile's market. Only a board serving both has a use for it:
        // with no country set, it says which part of the world to read.
        region,
        autoScroll: options.autoScroll !== false,
        active,
        maxPages,
        sleep
      };

      let page = 0;
      let dry = 0;
      try {
        for await (const batch of adapter.pages(ctx)) {
          page++;
          let fresh = 0;
          let matched = 0;
          for (const card of batch || []) {
            if (!active()) break;
            const job = toJob(card);
            if (!job || seen.has(job.key)) continue;
            seen.add(job.key);
            fresh++;
            // The site's own search matches loosely; only titles that
            // really are this search are streamed.
            if (!matches(job.title)) continue;
            matched++;
            found.set(job.key, job);
            post({ type: "JOB_FOUND", job });
          }
          status({ page });

          dry = matched ? 0 : dry + 1;
          if (!fresh || dry >= MAX_DRY_PAGES || !ctx.autoScroll || page >= maxPages || !active()) break;
          await sleep(PAGE_GAP_MS);
          if (!active()) break;
        }
      } catch (err) {
        // A page that cannot be read ends the paging; what was found stays.
        console.warn(`[bidbot] ${adapter.name}: reading results stopped — ${err?.message || err}`);
      } finally {
        harvesting = false;
        status({ harvestComplete: true });
      }
    }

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

    function stop() {
      streaming = false;
      status({ stopped: true });
      return { ok: true, total: found.size };
    }

    // A posting page. Waits for the description to appear — some boards
    // render it client-side — then hands over its markup and text.
    async function scrapeDetail() {
      const started = Date.now();
      let hit = null;
      for (;;) {
        const waited = Date.now() - started;
        hit = findDescription(adapter, waited);
        if (hit || waited >= DETAIL_WAIT_MS) break;
        await sleep(DETAIL_POLL_MS);
      }

      // The posting's own work type, where the board shows one, and the
      // structured data's remote flag.
      let workplace = [];
      try {
        workplace = [].concat(adapter.detail?.workplace?.() || []);
      } catch {
        workplace = [];
      }
      workplace.push(...BidbotWorkplace.structured());

      return {
        ok: true,
        url: location.href,
        ready: !!hit,
        isLinkedIn: false,
        originHref: null,
        originText: adapter.name,
        workplace: [...new Set(workplace.map(String).filter(Boolean))],
        descriptionHtml: hit ? hit.el.outerHTML : null,
        descriptionText: hit ? textOf(hit.el) : null,
        descriptionFound: !!hit,
        // Anything but the board's own block means its markup has moved.
        staleDetailClass: !!hit && hit.via !== "primary",
        descriptionVia: hit?.via || null
      };
    }

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      switch (msg?.type) {
        case "SCRAPE_DETAIL":
          scrapeDetail().then(sendResponse, (err) => sendResponse({ ok: false, error: err?.message || String(err) }));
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
          seen.clear();
          accepted = 0;
          sendResponse({ ok: true });
          return false;

        default:
          return false;
      }
    });
  }

  globalThis.BidbotEuKit = {
    run,
    titleMatcher,
    absolute,
    slug,
    textOf,
    sleep,
    getJson,
    getDocument,
    structuredDescription,
    densestBlock,
    MAX_PAGES
  };
})();
