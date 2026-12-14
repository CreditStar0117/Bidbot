// Runs on my.greenhouse.io and job-boards.greenhouse.io — declaratively at
// page load, and injected on demand by background.js when a tab turns out to
// have no listener.
//
// The Greenhouse counterpart of content.js and content-dice.js, answering the
// same messages (PING, START_STREAM, STOP_STREAM, ACCEPTED, FORGET,
// SCRAPE_DETAIL).
//
// Greenhouse is not one job board but thousands — one per company — and has
// no public search across them (MyGreenhouse's needs an account). What it does
// have is a free, public Job Board API for every company's board. So this
// script reads the boards in BOARDS below from inside the tab, keeps the
// remote jobs whose title matches the typed search, and streams them newest
// first. Each job arrives with its description already attached, the same way
// Himalayas' do, so background.js has no page to open for it — which matters
// here, because many companies send their Greenhouse job pages on to their own
// careers sites, where no content script runs.
//
// The page the run opens is only somewhere for this script to run.

// Injected twice would mean two listeners and every job streamed twice.
if (!window.__greenhouseFeedLoaded) {
  window.__greenhouseFeedLoaded = true;
  main();
}

function main() {
  // ==========================================================================
  // The boards — the only thing to touch to search more companies.
  //
  // Each entry is a board token: the <token> in job-boards.greenhouse.io/<token>
  // (or boards.greenhouse.io/<token>) on a company's careers page. A token
  // that does not exist, or a board that has gone, is skipped.
  // ==========================================================================

  const BOARDS = [
    "abnormalsecurity", "affirm", "airbnb", "airtable", "algolia", "andurilindustries",
    "anthropic", "asana", "bitwarden", "calendly", "chime", "circleci", "coinbase",
    "collibra", "consensys", "coreweave", "cribl", "databricks", "datadog", "dataiku",
    "discord", "dominodatalab", "doximity", "dremio", "dropbox", "duolingo", "fastly",
    "five9", "fivetran", "flexport", "gemini", "gitlab", "grafanalabs", "gusto",
    "hackerrank", "hubspotjobs", "humaninterest", "instacart", "intercom", "justworks",
    "labelbox", "lattice", "launchdarkly", "mercury", "mixpanel", "modernhealth",
    "netlify", "nextdoor", "nice", "pagerduty", "pendo", "pinterest", "planetscale",
    "purestorage", "reddit", "roblox", "rubrik", "sambanovasystems", "samsara", "sezzle",
    "sigmacomputing", "smartsheet", "snorkelai", "squarespace", "stripe", "tailscale",
    "tanium", "toast", "togetherai", "twilio", "upstart", "vercel", "yugabyte", "zscaler"
  ];

  // ==========================================================================
  // The Job Board API — https://developers.greenhouse.io/job-board.html
  //
  //   GET /v1/boards/<token>/jobs      -> { jobs: [{ id, title, absolute_url,
  //                                         location: { name }, company_name,
  //                                         first_published, updated_at }] }
  //   GET /v1/boards/<token>/jobs/<id> -> the same job plus `content`, its
  //                                       description as HTML-escaped HTML
  //
  // The API answers any origin (Access-Control-Allow-Origin: *), so the tab
  // can read it directly.
  // ==========================================================================

  const API = "https://boards-api.greenhouse.io/v1/boards";
  // Blank in the panel: the same fallback background.js uses.
  const DEFAULT_SEARCH_TITLE = "data engineer";

  // A job is kept when its location says remote — and only remote: not
  // "Hybrid - Remote" or "Remote or On-site, NYC" (workplace.js reads it) —
  // and is not a remote role tied to somewhere outside the United States —
  // "Remote - Canada", "Remote, EMEA". One that names the US as well
  // ("Remote - US or Canada") stays.
  const US = /\bU\.?S\.?A?\b|united states|north america|americas/i;
  const ABROAD = new RegExp(
    "\\b(canada|mexico|brazil|argentina|colombia|chile|peru|latam|latin america|" +
      "uk|united kingdom|england|london|ireland|dublin|germany|berlin|france|paris|spain|" +
      "portugal|netherlands|amsterdam|poland|romania|europe|emea|israel|india|bangalore|" +
      "apac|asia|japan|tokyo|singapore|korea|china|australia|new zealand|philippines)\\b",
    "i"
  );

  // Keep in step with MAX_ITEMS in content.js, sidepanel.js and MAX_STORED in
  // background.js — how many new jobs a run collects.
  const MAX_ITEMS = 50;
  const MAX_CANDIDATES = 400;
  // Boards are read a few at a time; a description is fetched only for a job
  // that is about to be streamed, one at a time with a gap.
  const BOARD_BATCH = 6;
  const DETAIL_GAP_MS = 300;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const textOf = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();

  // ==========================================================================
  // Reading one job
  // ==========================================================================

  // The words of the search, in order, each a whole word, with at most one
  // other word between two of them; the last may run on. So "data engineer"
  // takes "Senior Data Engineer", "Data Engineering Lead" and "Data/ML
  // Engineer", but not "Data Center Electrical Engineer", "Staff Data
  // Analyst" or "Metadata Engineer" — and "java engineer" takes "Java
  // Software Engineer" but not "JavaScript Engineer". Keep in step with the
  // same function in content-himalayas.js.
  function titleMatcher(search) {
    const words = String(search || "")
      .toLowerCase()
      .split(/[^a-z0-9+#]+/)
      .filter(Boolean)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const re = new RegExp(`(?:^|[^a-z0-9])${words.join("(?:[^a-z0-9]+[a-z0-9]+)?[^a-z0-9]+")}`, "i");
    return (title) => re.test(String(title || ""));
  }

  function remoteInUs(locationName) {
    const where = String(locationName || "");
    if (BidbotWorkplace.classify(where) !== "remote") return false;
    return US.test(where) || !ABROAD.test(where);
  }

  // `content` is HTML with its markup escaped once (&lt;p&gt;…). Unescaped
  // as text first, then read in an inert document so nothing in it loads or
  // runs. Shaped like a scraped block: one wrapping element.
  function descriptionOf(content) {
    if (!content) return null;
    const html = new DOMParser().parseFromString(content, "text/html").documentElement.textContent;
    const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
    const el = doc.body.firstElementChild;
    const text = textOf(el);
    return text ? { descriptionHtml: el.outerHTML, descriptionText: text } : null;
  }

  function readApiJob(board, item, index, prefetched) {
    const title = String(item?.title || "").trim();
    if (!title) return null;

    const company = String(item.company_name || "").trim() || board;
    // The company's own posting — where the application is made, and so the
    // link that is saved with the job.
    const href = item.absolute_url || `https://job-boards.greenhouse.io/${board}/jobs/${item.id}`;

    return {
      index,
      source: "greenhouse",
      title,
      company: company || null,
      href,
      // Read again by the worker, with the description, for remote only.
      location: item.location?.name || null,
      // Read with the list, so background.js need not open the page.
      prefetched,
      staleTitleClass: false,
      staleCompanyClass: !item.company_name,
      key: href || `${title}␟${company}`,
      foundAt: new Date().toISOString()
    };
  }

  // ==========================================================================
  // Streaming state
  // ==========================================================================

  const found = new Map(); // key -> job, this tab's dedupe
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
        // Any page on the host will do; the jobs come from the API.
        onRecommendPage: true,
        signedOut: false, // the Job Board API needs no account
        ...extra
      }
    });
  }

  // ==========================================================================
  // Reading the boards
  //
  // Every board's list first, so the matches from all of them can be put in
  // one order, newest first — otherwise the boards at the top of BOARDS would
  // fill the run every time. Then each match, in that order, has its
  // description fetched and is streamed. It stops once enough new jobs have
  // been accepted, or at the end of the matches.
  //
  // With auto-scroll off, only the first batch of boards is read, the
  // counterpart of reading only the first page on the other boards.
  // ==========================================================================

  async function getJson(url) {
    try {
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null; // offline, blocked, or not JSON
    }
  }

  // [{ board, item }] for every matching job on these boards.
  async function matchesOn(boards, matches) {
    const lists = await Promise.all(boards.map((b) => getJson(`${API}/${encodeURIComponent(b)}/jobs`)));
    const out = [];
    lists.forEach((list, i) => {
      for (const item of list?.jobs || []) {
        if (matches(item.title) && remoteInUs(item.location?.name)) out.push({ board: boards[i], item });
      }
    });
    return out;
  }

  const publishedAt = ({ item }) => Date.parse(item.first_published || item.updated_at || "") || 0;

  async function harvest(options) {
    if (harvesting) return;
    harvesting = true;
    status();

    const matches = titleMatcher(String(options.searchTitle || "").trim() || DEFAULT_SEARCH_TITLE);
    const boards = options.autoScroll === false ? BOARDS.slice(0, BOARD_BATCH) : BOARDS;

    try {
      const all = [];
      for (let i = 0; i < boards.length && streaming; i += BOARD_BATCH) {
        all.push(...(await matchesOn(boards.slice(i, i + BOARD_BATCH), matches)));
        status({ page: Math.min(i + BOARD_BATCH, boards.length), pages: boards.length });
      }
      all.sort((a, b) => publishedAt(b) - publishedAt(a));

      for (const { board, item } of all) {
        if (!streaming || accepted >= MAX_ITEMS || found.size >= MAX_CANDIDATES) break;
        const key = item.absolute_url || `https://job-boards.greenhouse.io/${board}/jobs/${item.id}`;
        if (found.has(key)) continue;

        const detail = await getJson(`${API}/${encodeURIComponent(board)}/jobs/${item.id}`);
        // ACCEPTED often lands during the fetch; nothing more once the run is full.
        if (!streaming || accepted >= MAX_ITEMS) break;

        // No description, nothing to write a resume from — and its page is
        // usually on the company's own site, out of this script's reach.
        const description = descriptionOf(detail?.content);
        const job = description && readApiJob(board, item, found.size + 1, description);
        if (job && !found.has(job.key)) {
          found.set(job.key, job);
          post({ type: "JOB_FOUND", job });
          status();
        }
        await sleep(DETAIL_GAP_MS);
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
  // Every streamed job carries its description, so this is not normally
  // reached; it answers for a job page on job-boards.greenhouse.io all the
  // same. The board and job id are in the path, so the API is asked rather
  // than the markup read.
  // ==========================================================================

  async function scrapeDetail() {
    const [, board, id] = /^\/([^/]+)\/jobs\/(\d+)/.exec(location.pathname) || [];
    const detail = board ? await getJson(`${API}/${encodeURIComponent(board)}/jobs/${id}`) : null;
    const description = descriptionOf(detail?.content);

    return {
      ok: true,
      url: location.href,
      ready: !!detail,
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
        accepted = 0;
        sendResponse({ ok: true });
        return false;

      default:
        return false;
    }
  });
}
