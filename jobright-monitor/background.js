// Service worker: opens the feed tab, guarantees a live content script in it,
// and persists everything the panel streams so the panel can be reopened
// without losing the list.

// Remote only. Defines globalThis.BidbotWorkplace; the same file is injected
// first into every board's tab, so the scripts there collect what the rules
// here read. See the "Remote only" section below.
import "./workplace.js";

// Country only. Defines globalThis.BidbotCountry: whether a remote job is open
// to someone living in the profile's country. Read only here, from the card's
// location and the posting's own text. See the "Country only" section below.
import "./country.js";

// Bid plans, their schedule and title routing: the rules, kept free of
// chrome.* so the tests run the same file. See "Bid plans" below.
import * as Auto from "./automation.js";
import * as Quality from "./quality.js";
import * as Applicant from "./applicant.js";
import * as Applying from "./applying.js";

const ORIGINS = ["https://jobright.ai", "https://www.jobright.ai"];
const TARGET = `${ORIGINS[0]}/jobs/recommend`;
const RECOMMEND_PATTERNS = ORIGINS.map((o) => `${o}/jobs/recommend*`);

// The job boards Auto can fetch from, picked in the panel. Each has the page
// a run opens, the tabs that count as that page, and the content script that
// reads it — both scripts answer the same messages, so everything after the
// feed tab is shared.
//
// Every board but Jobright searches by a keyword typed in the panel (Jobright's
// recommend page has no search term at all — it is personalized, not typed).
// A blank search falls back to the same "data engineer" the URL used to be
// hardcoded to.
//
// Only remote jobs are fetched. Every board that can filter its own search to
// remote is asked to here (or, for the boards read through an API, in its
// content script); BestJobs, DevJob and Jobright cannot be, and every board's
// results are checked again against what the card and the posting say — see
// "Remote only" below.
const DEFAULT_SEARCH_TITLE = "data engineer";

function diceSearchUrl(title) {
  const q = String(title || "").trim() || DEFAULT_SEARCH_TITLE;
  const params = new URLSearchParams({
    countryCode: "US",
    "filters.employmentType": "FULLTIME",
    "filters.workplaceTypes": "Remote",
    latitude: "38.7945952",
    location: "United States",
    locationPrecision: "Country",
    longitude: "-106.5348379",
    q
  });
  return `https://www.dice.com/jobs?${params.toString()}`;
}

// Glassdoor's SEO search URL bakes the keyword into the path twice: once as
// a dash-joined slug, and again as character offsets (`KO<start>,<end>`) into
// that same slug — seemingly for highlighting. Both have to move together or
// Glassdoor serves a mismatched or empty result page.
// Glassdoor's nation ids, as they appear in one of its own search URLs:
// /Job/romania-…-SRCH_IL.0,7_IN203_… means Romania is 203. Only the ones
// seen are here — a country that is not listed searches Glassdoor's own
// Remote location instead, and the per-job country rule filters what comes
// back, so an unknown country costs relevance and not correctness. To add
// one, search it on Glassdoor and copy the number after `_IN`.
const GLASSDOOR_NATIONS = { romania: 203 };

// Two searches, because Glassdoor is the one board both regions use.
//
// With a country: that nation's remote jobs, which is the URL Glassdoor
// itself builds — "romania-remote-data-engineer-jobs". The offsets in it are
// not decoration: IL.0,<n> is where the location ends in the slug and
// KO<a>,<b> is where the keyword runs, and Glassdoor reads the search back
// out of them.
//
// Without one: its Remote location (IS11047), as before.
function glassdoorSearchUrl(title, country) {
  const raw = String(title || "").trim() || DEFAULT_SEARCH_TITLE;
  const slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "data-engineer";
  const nation = GLASSDOOR_NATIONS[countrySlugOf(country)];

  if (nation) {
    const place = countrySlugOf(country);
    const keyword = `remote-${slug}`;
    const start = place.length + 1;
    return (
      `https://www.glassdoor.com/Job/${place}-${keyword}-jobs-` +
      `SRCH_IL.0,${place.length}_IN${nation}_KO${start},${start + keyword.length}.htm` +
      `?locId=${nation}&locT=N`
    );
  }

  const prefix = "remote-";
  const start = prefix.length;
  const end = start + slug.length;
  return (
    `https://www.glassdoor.com/Job/${prefix}${slug}-jobs-SRCH_IL.0,6_IS11047_KO${start},${end}.htm` +
    "?locId=11047&locT=S&remoteWorkType=1"
  );
}

// Himalayas lists remote jobs only. The page opened is its US list for the
// title; content-himalayas.js reads the jobs from the search API (the typed
// title goes along with START_STREAM), so the page only has to be on the site.
function himalayasSearchUrl(title) {
  const raw = String(title || "").trim() || DEFAULT_SEARCH_TITLE;
  const slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "data-engineer";
  return `https://himalayas.app/jobs/countries/united-states/${slug}`;
}

// Built In's remote search, narrowed to jobs open in the United States. Its
// "Fully Remote" filter also lists jobs that offer remote beside hybrid or
// office work ("Remote or Hybrid", "In-Office or Remote"); the worker drops
// those by the label on the card.
function builtinSearchUrl(title) {
  const search = String(title || "").trim() || DEFAULT_SEARCH_TITLE;
  const params = new URLSearchParams({ search, country: "USA", allLocations: "true" });
  return `https://builtin.com/jobs/remote?${params.toString()}`;
}

// Jobgether lists remote jobs only; this narrows them to ones open from the
// United States, with the same parameter its own pager links carry.
function jobgetherSearchUrl(title) {
  const keyword = String(title || "").trim() || DEFAULT_SEARCH_TITLE;
  const params = new URLSearchParams({ keyword, location: "united-states" });
  return `https://jobgether.com/search-offers?${params.toString()}`;
}

// Greenhouse has no public search page to open. MyGreenhouse, its site for
// job seekers, is just somewhere for content-greenhouse.js to run (signed out
// it is a sign-in page, and that is fine); the script reads the companies'
// boards through the API, with the typed title from START_STREAM. Not a
// job-boards.greenhouse.io board: those can redirect to the company's own
// site — Greenhouse's own goes to greenhouse.com — where no script runs.
const GREENHOUSE_HOME = "https://my.greenhouse.io/jobs";

// ---------------------------------------------------------------------------
// EU boards
//
// Each is read by content-eu-kit.js, which every EU board shares, plus a small
// adapter file of its own — so `script` is a list of files for them. A blank
// title falls back to the same default as the US boards.
// ---------------------------------------------------------------------------

const searchTitleOf = (title) => String(title || "").trim() || DEFAULT_SEARCH_TITLE;

// "Full-Stack Developer (Node.js)" -> "full-stack-developer-node-js": the form
// eJobs and Hipo put a keyword into their search paths.
const searchSlug = (title) =>
  searchTitleOf(title)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "data-engineer";

// BestJobs' Romania list for the keyword. content-bestjobs.js reads the jobs
// from the API behind that list. BestJobs has no remote filter to ask for:
// each job carries its work mode, and the hybrid and on-site ones are dropped
// in the worker.
function bestjobsSearchUrl(title) {
  return `https://www.bestjobs.eu/en/jobs-in-romania?${new URLSearchParams({ keyword: searchTitleOf(title) })}`;
}

// DevJob has no search page to open: content-devjob.js reads every live job
// from its public feed and keeps the ones whose title matches. Each carries
// its workplace (remote, hybrid or office), which the worker filters on.
const DEVJOB_HOME = "https://devjob.ro/";

// eJobs' remote list: "remote" stands where a city would in the path, the
// same page its "Remote (de acasă)" filter opens.
function ejobsSearchUrl(title) {
  return `https://www.ejobs.ro/locuri-de-munca/remote/${searchSlug(title)}`;
}

// Hipo's search with its "Remote" work filter: the page its filter form
// redirects to.
function hipoSearchUrl(title) {
  return `https://www.hipo.ro/locuri-de-munca/cautajobfiltre/Toate-Domeniile/Toate-Orasele/Remote/${searchSlug(title)}`;
}

// RemJobs' search is its home page; region=europe and workplace=remote are the
// same filters its own panel sets.
function remjobsSearchUrl(title) {
  return `https://www.remjobs.works/?${new URLSearchParams({ q: searchTitleOf(title), region: "europe", workplace: "remote" })}`;
}

// remote=remote is FirstEngineer's "On-site, hybrid or remote" filter.
function firstengineerSearchUrl(title) {
  return `https://firstengineer.work/jobs?${new URLSearchParams({ q: searchTitleOf(title), remote: "remote" })}`;
}

const EU_KIT = "content-eu-kit.js";

// Loaded into every board's tab before the board's own script(s): the
// work-type vocabulary the scripts read cards and postings with.
const WORKPLACE_SCRIPT = "workplace.js";
// Says whether a tab shows a bot check or a sign-in wall instead of the page;
// injected beside workplace.js into every board's tab.
const PAGECHECK_SCRIPT = "pagecheck.js";
// Finds where a posting applies (on the board, a link out, or an email);
// injected beside the other two.
const APPLYLINK_SCRIPT = "applylink.js";

// Only the searchable boards with a search page take the title in the url;
// Jobright's, Greenhouse's and DevJob's are fixed.
// Work Remotely files its lists by country rather than by search: the right
// opening page is the profile's own country, and the newest of everywhere for
// a profile that sets none. The adapter narrows it from there (country.js for
// the country itself, content-workremotely.js for the facets).
function workremotelySearchUrl(_title, country) {
  const slug = countrySlugOf(country);
  return slug ? `https://workremotely.eu/remote-jobs/${slug}` : "https://workremotely.eu/";
}

// "Romania" → "romania", for the boards that put the country in the path or
// in a filter. Blank for a profile that bids everywhere.
const countrySlugOf = (country) =>
  String(country || "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// EU Remote Jobs searches and filters by region in one URL, so the opening
// page is already the country's jobs for this title.
function euremotejobsSearchUrl(title, country) {
  const params = new URLSearchParams({ search_keywords: searchTitleOf(title) });
  const region = countrySlugOf(country);
  if (region) params.set("search_region", region);
  return `https://euremotejobs.com/jobs/?${params}`;
}

// Working Nomads renders its list from its own search index, so the opening
// page is only the board's list — the adapter asks the index itself.
function workingnomadsSearchUrl(title) {
  return `https://www.workingnomads.com/jobs?${new URLSearchParams({ search: searchTitleOf(title) })}`;
}

// CodeMind Jobs serves its lists as plain HTML at the same address its app
// shows them at, so the opening page is the search itself; the adapter reads
// it and the lists that follow (content-codemind.js).
function codemindSearchUrl(title, country) {
  const params = new URLSearchParams({ q: searchTitleOf(title), workplace: "remote" });
  if (country) params.set("country", country);
  return `https://jobs.codemind.site/?${params}`;
}

// Remotery has no search: its jobs are filed by role and place, and which roles
// a title means is the adapter's to work out (content-remotery.js). The page
// opened is only its list of everything.
const REMOTERY_HOME = "https://www.remotery.co/remote-jobs";

function sourceUrl(sourceKey, searchTitle, country) {
  if (sourceKey === "dice") return diceSearchUrl(searchTitle);
  if (sourceKey === "glassdoor") return glassdoorSearchUrl(searchTitle, country);
  if (sourceKey === "himalayas") return himalayasSearchUrl(searchTitle);
  if (sourceKey === "builtin") return builtinSearchUrl(searchTitle);
  if (sourceKey === "jobgether") return jobgetherSearchUrl(searchTitle);
  if (sourceKey === "bestjobs") return bestjobsSearchUrl(searchTitle);
  if (sourceKey === "ejobs") return ejobsSearchUrl(searchTitle);
  if (sourceKey === "hipo") return hipoSearchUrl(searchTitle);
  if (sourceKey === "remjobs") return remjobsSearchUrl(searchTitle);
  if (sourceKey === "firstengineer") return firstengineerSearchUrl(searchTitle);
  if (sourceKey === "workremotely") return workremotelySearchUrl(searchTitle, country);
  if (sourceKey === "euremotejobs") return euremotejobsSearchUrl(searchTitle, country);
  if (sourceKey === "workingnomads") return workingnomadsSearchUrl(searchTitle);
  if (sourceKey === "codemind") return codemindSearchUrl(searchTitle, country);
  if (sourceKey === "remotery") return REMOTERY_HOME;
  return null;
}

// `region` is which applications a board is for: a profile only runs on the
// boards of its own region (see START), so a US resume never goes to an EU job.
// As adjectives: "a US board", "European jobs".
const REGION_NAMES = { US: "US", EU: "European" };

// Which markets a board serves. Almost every one serves a single market and
// says so as a string; Glassdoor, Working Nomads, CodeMind Jobs and Remotery serve both
// and say so as a list.
const regionsOf = (source) => [].concat(source?.region || []);
const servesRegion = (source, region) => regionsOf(source).includes(region);
// A board of one market, for the places that need a single answer: the plan's
// routing tables. A board of two has no single answer, and a routed step on
// one is refused at Save (automation.js).
const soleRegionOf = (source) => regionsOf(source)[0] || "US";

const SOURCES = {
  jobright: { name: "Jobright", region: "US", url: TARGET, patterns: RECOMMEND_PATTERNS, script: "content.js" },
  dice: {
    name: "Dice",
    region: "US",
    url: diceSearchUrl(),
    patterns: ["https://www.dice.com/jobs*"],
    script: "content-dice.js"
  },
  glassdoor: {
    name: "Glassdoor",
    // A board both regions use: it lists jobs in every country, and which
    // ones a run sees is the search URL's business, not the board's. So are
    // Working Nomads, CodeMind Jobs and Remotery; every other board is one market's.
    region: ["US", "EU"],
    url: glassdoorSearchUrl(),
    patterns: ["https://www.glassdoor.com/Job/*"],
    script: "content-glassdoor.js"
  },
  himalayas: {
    name: "Himalayas",
    region: "US",
    url: himalayasSearchUrl(),
    // The list pages only — job pages (/companies/…) are not feed tabs.
    patterns: ["https://himalayas.app/jobs*"],
    script: "content-himalayas.js"
  },
  builtin: {
    name: "Built In",
    region: "US",
    url: builtinSearchUrl(),
    // The search pages only — job pages are /job/…, not /jobs.
    patterns: ["https://builtin.com/jobs*"],
    script: "content-builtin.js"
  },
  jobgether: {
    name: "Jobgether",
    region: "US",
    url: jobgetherSearchUrl(),
    // The search pages only — offer pages are /offer/….
    patterns: ["https://jobgether.com/search-offers*"],
    script: "content-jobgether.js"
  },
  greenhouse: {
    name: "Greenhouse",
    region: "US",
    url: GREENHOUSE_HOME,
    // Signed out, /jobs lands on /users/sign_in; any MyGreenhouse tab will do.
    patterns: ["https://my.greenhouse.io/*"],
    script: "content-greenhouse.js"
  },

  // Europe. Every pattern is the board's list pages only — never its posting
  // pages, which are opened and closed by the visit queue.
  bestjobs: {
    name: "BestJobs",
    region: "EU",
    url: bestjobsSearchUrl(),
    patterns: ["https://www.bestjobs.eu/en/jobs*"], // postings are /en/job/<slug>
    script: [EU_KIT, "content-bestjobs.js"]
  },
  devjob: {
    name: "DevJob.ro",
    region: "EU",
    url: DEVJOB_HOME,
    patterns: ["https://devjob.ro/", "https://devjob.ro/?*"], // postings are /jobs/<slug>
    script: [EU_KIT, "content-devjob.js"]
  },
  ejobs: {
    name: "eJobs",
    region: "EU",
    url: ejobsSearchUrl(),
    patterns: ["https://www.ejobs.ro/locuri-de-munca*"], // postings are /user/locuri-de-munca/…
    script: [EU_KIT, "content-ejobs.js"]
  },
  hipo: {
    name: "Hipo",
    region: "EU",
    url: hipoSearchUrl(),
    patterns: ["https://www.hipo.ro/locuri-de-munca/cautajob*"], // postings are …/locuri_de_munca/<id>/…
    script: [EU_KIT, "content-hipo.js"]
  },
  remjobs: {
    name: "RemJobs",
    region: "EU",
    url: remjobsSearchUrl(),
    patterns: ["https://www.remjobs.works/", "https://www.remjobs.works/?*"], // postings are /job/…
    script: [EU_KIT, "content-remjobs.js"]
  },
  firstengineer: {
    name: "FirstEngineer",
    region: "EU",
    url: firstengineerSearchUrl(),
    patterns: ["https://firstengineer.work/jobs*"], // postings are /job/<slug>
    script: [EU_KIT, "content-firstengineer.js"]
  },
  workremotely: {
    name: "Work Remotely",
    region: "EU",
    url: workremotelySearchUrl(),
    // The country and facet lists and the home page — postings are /jobs/<slug>.
    patterns: ["https://workremotely.eu/", "https://workremotely.eu/remote-jobs*"],
    script: [EU_KIT, "content-workremotely.js"]
  },
  euremotejobs: {
    name: "EU Remote Jobs",
    region: "EU",
    url: euremotejobsSearchUrl(),
    // The search and the region lists — postings are /job/<slug>/.
    patterns: ["https://euremotejobs.com/jobs*", "https://euremotejobs.com/job-region/*"],
    script: [EU_KIT, "content-euremotejobs.js"]
  },
  workingnomads: {
    name: "Working Nomads",
    // Remote jobs held from anywhere, over half of them from the USA: both
    // markets, the adapter asking for the places the profile can hold.
    region: ["US", "EU"],
    url: workingnomadsSearchUrl(),
    // Its list page. Postings are /jobs/<slug>, which the visit queue opens.
    patterns: ["https://www.workingnomads.com/jobs*"],
    script: [EU_KIT, "content-workingnomads.js"]
  },
  codemind: {
    name: "CodeMind Jobs",
    // Software jobs in every country: both markets, the adapter reading the
    // profile's country, or its market's part of the world.
    region: ["US", "EU"],
    url: codemindSearchUrl(),
    // The home page and its searches. Postings are /jobs/<slug>, which the
    // visit queue opens.
    patterns: ["https://jobs.codemind.site/", "https://jobs.codemind.site/?*"],
    script: [EU_KIT, "content-codemind.js"]
  },
  remotery: {
    name: "Remotery",
    // Remote jobs worldwide, most of them in the USA: both markets, the
    // adapter reading the lists of the places the profile can hold.
    region: ["US", "EU"],
    url: REMOTERY_HOME,
    // Its lists, /remote-jobs and /remote-<role>-jobs. Postings are
    // /job/<slug>, which the visit queue opens.
    patterns: ["https://www.remotery.co/remote-*"],
    script: [EU_KIT, "content-remotery.js"]
  }
};

// Every board's list page — Stop and Clear reach whichever one is open.
const FEED_PATTERNS = Object.values(SOURCES).flatMap((s) => s.patterns);

// A job carries the board it came from; Jobright's cards predate the field.
const sourceOf = (job) => SOURCES[job?.source] || SOURCES.jobright;

const feedTabIds = async () =>
  (await chrome.tabs.query({ url: FEED_PATTERNS })).map((t) => t.id).filter((id) => typeof id === "number");
// A run collects at most this many, so the store holds the most recent run.
// Keep in step with MAX_ITEMS in content.js and sidepanel.js.
const MAX_STORED = 50;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A sleep that Stop can cut short: rejects with the signal's reason the moment
// it aborts, so a retry wait never holds a stopped run open.
function wait(ms, signal) {
  if (!signal) return sleep(ms);
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// ---------------------------------------------------------------------------
// Work nothing is waiting for
//
// An alarm's callback, the first look at what this worker inherited, a click
// on a notification: each starts an async chain with no caller to catch it.
// Left bare, a rejection in one lands on chrome://extensions as "Uncaught (in
// promise)", where it stays until someone clears it and buries any error that
// does matter.
//
// Most of them are not faults at all. Chrome stops a service worker whenever
// it likes — and reloading the extension stops it outright — so a chain in
// flight at that moment rejects with Chrome's own "No SW", meaning only that
// the worker it was talking to has gone. Nothing is lost: whatever a run
// still owed is picked up by the next worker's resumeRun(), which is the
// first thing it does.
//
// So: a teardown is noted and nothing more, and anything else is a warning
// naming what was running when it failed.
// ---------------------------------------------------------------------------

// Chrome's wording for "the worker you were talking to is gone", in the
// several shapes it comes in.
const WORKER_GONE = /\bno sw\b|service worker|extension context invalidated|message port closed/i;

function detached(what, promise) {
  return Promise.resolve(promise).catch((err) => {
    const why = err?.message || String(err);
    if (WORKER_GONE.test(why)) console.log(`[jobright] ${what}: the worker was taken down first (${why})`);
    else console.warn(`[jobright] ${what} failed: ${why}`);
  });
}

// ---------------------------------------------------------------------------
// The toolbar button opens the panel directly — there is no popup.
// ---------------------------------------------------------------------------

chrome.runtime.onInstalled.addListener(enableActionOpensPanel);
chrome.runtime.onStartup.addListener(enableActionOpensPanel);

async function enableActionOpensPanel() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch {
    // Chrome older than the side panel API; nothing to fall back to.
  }
}

// ---------------------------------------------------------------------------
// Storage
//
// JOB_FOUND messages arrive in bursts, and each one is a read-modify-write of
// the same key. Run them through one promise chain so a burst cannot
// interleave two reads and lose jobs.
// ---------------------------------------------------------------------------

let writeQueue = Promise.resolve();
const serialize = (fn) => (writeQueue = writeQueue.then(fn, fn));

async function addJob(job) {
  return serialize(async () => {
    const { jobs = [] } = await chrome.storage.local.get("jobs");
    if (jobs.some((j) => j.key === job.key)) return jobs.length;

    jobs.push(job);
    const trimmed = jobs.slice(-MAX_STORED);
    await chrome.storage.local.set({ jobs: trimmed });
    await setBadge(trimmed.length);
    return trimmed.length;
  });
}

// Merges a detail reading onto an already-stored job. Goes through the same
// queue as addJob so a detail write cannot land between another write's read
// and set.
async function updateJob(key, patch) {
  return serialize(async () => {
    const { jobs = [] } = await chrome.storage.local.get("jobs");
    const i = jobs.findIndex((j) => j.key === key);
    if (i === -1) return;
    jobs[i] = { ...jobs[i], ...patch };
    await chrome.storage.local.set({ jobs });
  });
}

// ---------------------------------------------------------------------------
// Resume styles
//
// Each style is a whole template file. They are interchangeable: every one
// carries the same holes the builder fills — the header (h1.name, .title,
// .contact), #summary, #skills, and a <div class="job"> the builder copies once
// per role — and differs only in how the page looks. Adding a style is a file plus a line here plus an <option> in
// sidepanel.html; no other code changes.
//
// Declared above the profile because PROFILE_DEFAULTS reads the default from
// it, and a const is not hoisted.
// ---------------------------------------------------------------------------

const RESUME_STYLES = {
  "DE-1": "resume_temples/resume-template-DE-1.html",
  "SF-1": "resume_temples/resume-template-sf1.html",
  "SF-2": "resume_temples/resume-template-sf2.html",
  "DA-1": "resume_temples/resume-template-da1.html",
  "FS-1": "resume_temples/resume-template-fs1.html",
  "FS-2": "resume_temples/resume-template-fs2.html",
  "EU-1": "resume_temples/resume-template-eu1.html"
};

const DEFAULT_RESUME_STYLE = "DE-1";

// Styles added from the panel with "Style add". An extension cannot write into
// its own install directory at runtime, so the chosen file's HTML is kept in
// chrome.storage.local instead, keyed by style name: { name: { file, html } }.
// They sit alongside RESUME_STYLES and are used exactly like them.
async function getCustomStyles() {
  const { customStyles = {} } = await chrome.storage.local.get("customStyles");
  return customStyles;
}

const listCustomStyles = (styles) =>
  Object.entries(styles).map(([name, s]) => ({ name, file: s.file }));

// The holes buildResumeHtml cannot do without, matched the same way — a file
// missing one would build a resume with that part silently left out. The
// header is not required: a style without it keeps its own.
function missingHoles(html) {
  const missing = [];
  if (!/<p[^>]*id="summary"[^>]*>[\s\S]*?<\/p>/.test(html)) missing.push('<p id="summary">');
  if (!/<div[^>]*id="skills"[^>]*>[\s\S]*?<\/div>/.test(html)) missing.push('<div id="skills">');
  // A fresh RegExp: JOB_BLOCK_RE is global, and .test on it would carry
  // lastIndex over from one call to the next.
  if (!new RegExp(JOB_BLOCK_RE.source).test(html)) {
    missing.push('<div class="job"> holding a <ul data-exp="0">');
  }
  return missing;
}

async function addCustomStyle(name, file, html) {
  name = String(name || "").trim().slice(0, 40);
  if (!name) throw new Error("the style needs a name");
  if (Object.hasOwn(RESUME_STYLES, name)) {
    throw new Error(`"${name}" is a built-in style — rename the file`);
  }
  const missing = missingHoles(String(html || ""));
  if (missing.length) throw new Error(`the file has no ${missing.join(", ")}`);

  const styles = await getCustomStyles();
  const replaced = Object.hasOwn(styles, name);
  styles[name] = { file: String(file || ""), html: String(html) };
  await chrome.storage.local.set({ customStyles: styles });
  return { name, replaced, styles: listCustomStyles(styles) };
}

async function removeCustomStyle(name) {
  const styles = await getCustomStyles();
  delete styles[name];
  await chrome.storage.local.set({ customStyles: styles });

  // A profile left pointing at the removed style goes back to the default,
  // rather than quietly falling back on every job.
  const profile = await getProfile();
  if (profile.resumeStyle === name) await setProfile({ resumeStyle: DEFAULT_RESUME_STYLE });
  return { styles: listCustomStyles(styles), profile: await getProfile() };
}

// ---------------------------------------------------------------------------
// Profile — the OpenAI key, model and prompt set under ChatGPT setting.
//
// The key lives in chrome.storage.local, which is not encrypted: anyone with
// access to this Chrome profile's directory can read it. That is the same
// exposure as any extension holding a key, but it is worth knowing, and it is
// why the key is never sent anywhere except api.openai.com.
// ---------------------------------------------------------------------------

// Nothing is appended to the prompt at send time, so the default has to carry
// the output format itself — otherwise a fresh install produces answers the
// builder cannot read.
const PROFILE_DEFAULTS = {
  apiKey: "",
  model: "gpt-4o-mini",

  // Which country this profile's applications are filed under in the shared
  // archive — sent with every save so the dashboard puts it on that tab.
  // Blank leaves it off every tab there rather than guessing.
  countryName: "",

  // Bid only on jobs open to someone living in this country, by name
  // ("Romania"). A board's remote search returns remote-inside-Germany roles
  // beside remote-across-Europe ones; this drops the first kind before its
  // link is opened. A job that says Europe, the EU or anywhere is kept, and
  // so is one that names no place at all. Blank bids on every country, which
  // is what every profile did before this setting existed. See country.js.
  onlyCountry: "",

  // How much of a region counts as that country. Off, a posting open to
  // Europe, the EU or anywhere is kept, since someone in the country can
  // take it. On, only the country itself or a region it is part of short of
  // the world (Europe, the EU, EMEA, CEE) counts: worldwide-only postings are
  // dropped with the ones in other countries. See country.js.
  strictCountry: false,

  // Who this profile applies as, and the key the duplicate check is scoped to.
  // A company this applicant has already applied to is never fetched again,
  // while a different applicant still sees it as new. Blank is matched against
  // the records filed with no applicant rather than against everyone's.
  applicant: "",

  // Which template the resume is laid out with — a key of RESUME_STYLES.
  // Every style is filled from the same answer, so switching is purely
  // cosmetic and takes effect on the next job generated.
  resumeStyle: DEFAULT_RESUME_STYLE,

  // Which boards this profile bids on — "US" or "EU". Start refuses a board
  // of the other region. A profile stored before regions existed reads as US,
  // which is what every board it could have been used on was.
  region: "US",

  // The candidate's full resume, sent with every job so the tailored one is
  // built from real experience rather than from the job description alone.
  masterResume: "",

  // A summary used word for word in place of the one the model writes. Blank
  // lets the model write it, as before.
  fixedSummary: "",

  // The shipped template this profile was loaded from, if any — set by Load
  // and kept by Save. Templates cannot be saved under their own names, so
  // this is how the default EU routing finds the profiles made from them.
  template: "",

  // Quality rules for the answers, as the panel shows them: roles one per
  // line as "Title | Company | Location | Dates", bullets per role as
  // "7/5/5/5/2", the skill lines, the fewest words per bullet, words never to
  // use, the headline. Blank switches a rule off. See quality.js.
  qualityRoles: "",
  qualityBullets: "",
  qualitySkillLines: "",
  qualityMinWords: "",
  qualityBanned: "",
  qualityHeadline: "",

  // What this profile applies with: the applicant's details, the answers the
  // person has given, and the application preferences (consents, attestation,
  // generated answers, per-site modes). Kept here, sent only to the form being
  // filled and to the local backend inside a receipt — never to OpenAI. See
  // applicant.js.
  ...Applicant.APPLY_DEFAULTS,

  prompt: [
    "You are an expert resume writer. Given the job description and the master",
    "resume below, write a tailored resume and a cover letter for the job.",
    "Use only experience found in the master resume — never invent employers,",
    "titles, dates or achievements.",
    "",
    "Return ONLY JavaScript source, no prose and no code fence, in exactly this form:",
    "",
    "const resume = {",
    '  "CONTACT": ["Full name", "Headline title", "City, ST ZIP", "phone", "email", "https://linkedin.com/in/…"],',
    '  "SUMMARY": "one paragraph",',
    '  "SKILLS": ["Label: a, b, c"],',
    '  "EXPERIENCE": [',
    '    ["Company", "Job title", "Location", "Start – End", "bullet", "bullet"]',
    "  ],",
    '  "CERTIFICATIONS": ["Certification name"],',
    '  "EDUCATION": [',
    '    ["School", [["Degree", "Field of study"]], "Year"]',
    "  ]",
    "};",
    'const coverletter = "the cover letter for this job, plain text";',
    "",
    "EXPERIENCE holds one array per role, most recent first, 3 to 7 roles. Each",
    "starts with the company, the job title, the location and the dates, then the bullets.",
    "EDUCATION holds one array per school; its middle item lists every degree earned",
    "there. CERTIFICATIONS is [] when the master resume lists none.",
    "Use double-quoted strings and keys. Plain text only — no HTML, no markdown."
  ].join("\n")
};

async function getProfile() {
  const { profile } = await chrome.storage.local.get("profile");
  return withDefaults(profile);
}

// The defaults under what is stored.
function withDefaults(profile) {
  const out = { ...PROFILE_DEFAULTS, ...(profile || {}) };
  // Site modes were once kept per profile; they are the application queue's
  // now, one per site for every profile.
  delete out.siteModes;
  return out;
}

async function setProfile(patch) {
  const profile = { ...(await getProfile()), ...patch };
  profile.region = profile.region === "EU" ? "EU" : "US";
  // Rules that cannot be read are refused at Save, not found out on a job.
  if (Quality.QUALITY_FIELDS.some((f) => patch?.[f] !== undefined)) {
    const { errors } = Quality.parseRules(profile);
    if (errors.length) throw new Error(`quality rules: ${errors.join("; ")}`);
  }
  if (Applicant.APPLY_FIELDS.some((f) => patch?.[f] !== undefined)) {
    const errors = Applicant.validate(profile);
    if (errors.length) throw new Error(`applicant details: ${errors.join("; ")}`);
  }
  await chrome.storage.local.set({ profile });
  return profile;
}

// ---------------------------------------------------------------------------
// Saved profiles and templates
//
// The whole Settings setup can be kept under a name and loaded back, so moving
// between US and EU bidding is a Load and a Save instead of pasting a prompt
// and a master resume again. The active profile stays where it always was
// (`profile`); named ones sit beside it in `savedProfiles`.
//
// The API key is never copied into a named profile: it is one key for every
// profile, and a copy per profile would be one more place to leak it from.
//
// Templates are named profiles that ship with the extension. Their long texts
// are files under presets/, read the way the resume templates are.
// ---------------------------------------------------------------------------

const SAVED_FIELDS = Object.keys(PROFILE_DEFAULTS).filter((f) => f !== "apiKey");
const MAX_PROFILE_NAME = 60;

const EU_TEMPLATE_BASE = {
  region: "EU",
  countryName: "Romania",
  onlyCountry: "Romania",
  resumeStyle: "EU-1",
  masterResume: { file: "presets/eu-master-resume.txt" },
  fixedSummary: { file: "presets/eu-fixed-summary.txt" }
};

// Each ships the quality rules its prompt asks for; only the headline differs.
const PROFILE_TEMPLATES = {
  "EU · Full stack": {
    ...EU_TEMPLATE_BASE,
    ...Quality.EU_QUALITY,
    qualityHeadline: "Senior Software Engineer",
    prompt: { file: "presets/eu-fullstack-prompt.txt" }
  },
  "EU · Data engineer": {
    ...EU_TEMPLATE_BASE,
    ...Quality.EU_QUALITY,
    qualityHeadline: "Senior Data Engineer",
    prompt: { file: "presets/eu-data-engineer-prompt.txt" }
  }
};

const presetCache = new Map();

async function readPreset(file) {
  if (presetCache.has(file)) return presetCache.get(file);
  let res;
  try {
    res = await fetch(chrome.runtime.getURL(file));
  } catch {
    res = null;
  }
  if (!res?.ok) throw new Error(`could not read ${file} — check it exists, then reload the extension`);
  // Trailing newlines are an editor's, not the text's.
  const text = (await res.text()).replace(/\s+$/, "");
  presetCache.set(file, text);
  return text;
}

async function templateFields(name) {
  const spec = PROFILE_TEMPLATES[name];
  const fields = { template: name };
  for (const [key, value] of Object.entries(spec)) {
    fields[key] = value && typeof value === "object" ? await readPreset(value.file) : value;
  }
  return fields;
}

async function getSavedProfiles() {
  const { savedProfiles = {} } = await chrome.storage.local.get("savedProfiles");
  return savedProfiles;
}

const profileLists = (saved) => ({
  saved: Object.keys(saved).sort((a, b) => a.localeCompare(b)),
  templates: Object.keys(PROFILE_TEMPLATES)
});

const pickSaved = (profile) =>
  Object.fromEntries(SAVED_FIELDS.filter((f) => profile?.[f] !== undefined).map((f) => [f, profile[f]]));

// A named profile's fields — never the key. A template has every field it
// sets and nothing else; the panel keeps what is typed for the rest.
async function loadNamedProfile(name, template) {
  if (template) {
    if (!Object.hasOwn(PROFILE_TEMPLATES, name)) throw new Error(`no template called "${name}"`);
    return templateFields(name);
  }
  const saved = await getSavedProfiles();
  if (!Object.hasOwn(saved, name)) throw new Error(`no saved profile called "${name}"`);
  return pickSaved(saved[name]);
}

// Stores the form under `name` and makes it the active profile, the way "Save
// as" does anywhere: afterwards what is on screen is saved, under that name.
async function saveProfileAs(name, form) {
  name = String(name || "").trim().slice(0, MAX_PROFILE_NAME);
  if (!name) throw new Error("the profile needs a name");
  if (Object.hasOwn(PROFILE_TEMPLATES, name)) throw new Error(`"${name}" is a template's name — pick another`);

  const saved = await getSavedProfiles();
  const replaced = Object.hasOwn(saved, name);
  // The typed key is saved to the active profile, as plain Save would, but
  // pickSaved keeps it out of the named copy.
  const key = form?.apiKey === undefined ? {} : { apiKey: String(form.apiKey).trim() };
  const profile = await setProfile({ ...pickSaved(form), ...key });
  saved[name] = pickSaved(profile);
  await chrome.storage.local.set({ savedProfiles: saved });
  return { name, replaced, profile, profiles: profileLists(saved) };
}

async function deleteSavedProfile(name) {
  if (Object.hasOwn(PROFILE_TEMPLATES, name)) throw new Error("a template cannot be deleted");
  const saved = await getSavedProfiles();
  delete saved[name];
  await chrome.storage.local.set({ savedProfiles: saved });
  return { profiles: profileLists(saved) };
}

// ---------------------------------------------------------------------------
// Theme — light by default; dark is an explicit choice the panel saves here,
// not a system-preference follow.
// ---------------------------------------------------------------------------

const DEFAULT_THEME = "light";

async function getTheme() {
  const { theme } = await chrome.storage.local.get("theme");
  return theme === "dark" ? "dark" : DEFAULT_THEME;
}

async function setTheme(theme) {
  const next = theme === "dark" ? "dark" : "light";
  await chrome.storage.local.set({ theme: next });
  return next;
}

async function clearJobs() {
  return serialize(async () => {
    await chrome.storage.local.set({ jobs: [] });
    await setBadge(0);
  });
}

async function setBadge(count) {
  await chrome.action.setBadgeText({ text: count ? String(count) : "" });
  await chrome.action.setBadgeBackgroundColor({ color: "#2563eb" });
}

// ---------------------------------------------------------------------------
// Tab handling
// ---------------------------------------------------------------------------

// Arms the listeners *before* reading tab.status, so a tab that finishes
// loading between the two cannot leave us waiting for an event that already
// fired.
function waitForComplete(tabId, timeoutMs = 30000, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      signal?.removeEventListener("abort", onAbort);
      clearTimeout(timer);
      err ? reject(err) : resolve();
    };

    // Stop has to interrupt the wait, not merely be noticed after it: a page
    // that never finishes loading would otherwise hold the queue for the full
    // timeout after the user asked it to stop.
    const onAbort = () => finish(new Error(STOPPED));
    if (signal?.aborted) return finish(new Error(STOPPED));
    signal?.addEventListener("abort", onAbort, { once: true });

    const onUpdated = (id, info) => {
      if (id === tabId && info.status === "complete") finish();
    };
    const onRemoved = (id) => {
      if (id === tabId) finish(new Error("the feed tab was closed while loading"));
    };
    const timer = setTimeout(() => finish(new Error("the feed tab timed out loading")), timeoutMs);

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);

    chrome.tabs.get(tabId).then(
      (tab) => {
        if (tab.status === "complete") finish();
      },
      () => finish(new Error("the feed tab no longer exists"))
    );
  });
}

// Reuses an already-open recommend tab; the site is behind a login, so reusing
// it keeps the session warm and avoids tab churn.
//
// The tab is focused rather than opened in the background on purpose: the list
// is virtualized, and a backgrounded tab throttles timers and may not mount
// offscreen rows at all, which would stall the harvest.
async function openFeedTab(source = SOURCES.jobright) {
  const tabs = await chrome.tabs.query({ url: source.patterns });
  const existing = tabs.find((t) => typeof t.id === "number");

  if (existing) {
    // A searchable board's tab on some other search is sent to the configured one.
    const onTarget = source === SOURCES.jobright || existing.url === source.url;
    await chrome.tabs.update(existing.id, onTarget ? { active: true } : { active: true, url: source.url });
    await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
    if (!onTarget || existing.status !== "complete") await waitForComplete(existing.id);
    feedTabId = existing.id;
    return existing.id;
  }

  const tab = await chrome.tabs.create({ url: source.url, active: true });
  await waitForComplete(tab.id);
  feedTabId = tab.id;
  return tab.id;
}

// ---------------------------------------------------------------------------
// Reaching the content script
//
// "Could not establish connection. Receiving end does not exist." means no
// content script is listening in that tab. Causes, all of them live here:
//
//   1. The extension was reloaded or updated while the tab was already open —
//      the old script is dead and a new one was never injected.
//   2. The page was reached by SPA navigation. jobright.ai is Next.js, so
//      arriving at /jobs/recommend from another route is a pushState, not a
//      document load, and never triggers injection.
//   3. The document reached "complete" but the script had not registered its
//      listener yet — "complete" and run_at:document_idle are different
//      instants.
//   4. The tab is on www.jobright.ai, outside the match patterns.
//
// (2) and (4) are handled in the manifest, which matches the whole site on
// both hosts. (1) and (3) are handled here: ping first, inject when nothing
// answers, retry while the page settles.
// ---------------------------------------------------------------------------

async function ping(tabId) {
  try {
    const reply = await chrome.tabs.sendMessage(tabId, { type: "PING" });
    return reply?.ok === true;
  } catch {
    return false; // no receiving end (yet)
  }
}

async function ensureContentScript(tabId, { attempts = 5, gapMs = 300, signal, script = "content.js" } = {}) {
  if (await ping(tabId)) return;

  let lastError = null;
  for (let i = 0; i < attempts; i++) {
    if (signal?.aborted) throw new Error(STOPPED);
    try {
      // Every content script no-ops on re-injection, so injecting a tab that
      // already has one costs nothing and cannot double up the stream. An EU
      // board's script is two files, the shared kit first; every board's is
      // preceded by the work-type reader they all share.
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: false },
        files: [WORKPLACE_SCRIPT, PAGECHECK_SCRIPT, APPLYLINK_SCRIPT, ...[].concat(script)]
      });
    } catch (err) {
      lastError = err; // navigated mid-inject, or not an injectable page
    }

    if (await ping(tabId)) return;
    await sleep(gapMs * (i + 1));
  }

  throw new Error(
    "the job board tab is not responding" +
      (lastError ? ` (injection failed: ${lastError.message})` : "") +
      " — try reloading it"
  );
}

async function tell(tabId, message, script) {
  await ensureContentScript(tabId, { script });
  return chrome.tabs.sendMessage(tabId, message);
}

// ---------------------------------------------------------------------------
// The detail pass
//
// Each caught card's URL is opened in its own tab, switched to, read, and
// closed. Focusing the tab also makes the read more reliable: a backgrounded
// tab can defer rendering, so a detail page that is never shown may not paint
// the block we are waiting for.
//
// The cost is that the browser visibly walks through jobs while the queue
// drains. Set FOCUS_DETAIL_TABS to false to go back to reading them out of
// sight.
//
// One at a time, with a gap between visits. This is someone's site being
// opened once per job, and a burst of parallel tabs would be both rude and
// slower in practice.
// ---------------------------------------------------------------------------

const FOCUS_DETAIL_TABS = true;

// Marker for "the user pressed Stop", so an interrupted job is reported as
// stopped rather than as a failure the user has to worry about.
const STOPPED = "stopped by user";
const wasStopped = (err) => (err?.message || String(err)) === STOPPED;

const DETAIL_GAP_MS = 700;
const DETAIL_LOAD_TIMEOUT = 25000;

// The POST happens here rather than in the content script on purpose. A
// content script's fetch runs against the page's own origin, so posting to
// localhost from jobright.ai would be a cross-origin request needing CORS
// headers on your server. The service worker fetches as the extension, and a
// host permission covers it with no CORS involvement.
//
// Note the manifest grants "http://localhost/*", not ".../localhost:4500/*" —
// Chrome match patterns cannot carry a port, and the portless form covers
// every port on that host.
const API_BASE = "http://localhost:4500";
const CHECK_ENDPOINT = `${API_BASE}/get-item`;
const SAVE_ENDPOINT = `${API_BASE}/save-data`;
// Run history entries, for the dashboard's Runs view.
const RUNS_ENDPOINT = `${API_BASE}/api/runs`;
const SAVE_TIMEOUT_MS = 10000;

const queue = [];
const queued = new Set(); // keys ever enqueued, so a re-scan cannot double-visit
let draining = false;
let visitEnabled = true;
let saveEnabled = true;
let visitedCount = 0;
let savedCount = 0;
let skippedCount = 0; // company already applied to or taken this run, so never fetched
let notRemoteCount = 0; // hybrid or on-site, by its card or its posting — see "Remote only"
let notCountryCount = 0; // anchored to another country — see "Country only"
let generatedCount = 0;
let feedTabId = null; // the recommendations tab, used as the detail tabs' opener

// One controller per run. Stop aborts it, which unblocks every await in the
// queue at once — the page load being waited on, the scrape reply, and the
// POST — instead of letting the current job run to completion first.
let runAbort = null;
const runSignal = () => runAbort?.signal;

function beginRun() {
  runAbort?.abort();
  runAbort = new AbortController();
}

function abortRun() {
  runAbort?.abort();
  runAbort = null;
}

// ---------------------------------------------------------------------------
// Keeping the worker alive for the length of a run
//
// A run is minutes long and one generation alone is allowed two of them, but a
// Manifest V3 service worker is torn down after about 30 seconds of inactivity
// -- and a fetch in flight does not count as activity. Every other wait in the
// loop does, because each is a chrome.* call: opening the tab, scraping it,
// writing the job back to storage. The OpenAI call is the one stretch of a run
// that makes no such call, which is why a run always died there and nowhere
// else. Nothing catches it, either: the worker is suspended mid-fetch, so the
// loop's `finally` never runs, no status ever goes out, and the panel is left
// reading "writing resume" over a queue that no longer exists.
//
// Any extension API call resets that timer. A run holds the worker open with a
// bare one on a timer comfortably inside the 30 seconds, and lets go when it is
// done. Held by count, not by a flag: the check queue and the visit queue run
// at the same time, and the worker has to stay up for the slower of the two.
// ---------------------------------------------------------------------------

const KEEPALIVE_MS = 20000;
let keepaliveTimer = null;
let keepaliveHolds = 0;

function holdWorker() {
  keepaliveHolds += 1;
  if (!keepaliveTimer) {
    // Making the call is the whole point; nothing wants the answer.
    keepaliveTimer = setInterval(() => {
      chrome.runtime.getPlatformInfo().catch(() => {});
    }, KEEPALIVE_MS);
  }

  let released = false;
  return () => {
    // A hold is released from a `finally`, and a `finally` is easy to reach
    // twice. Letting go once is all it may ever do, or an overlapping run
    // would drop the count below the holds still outstanding.
    if (released) return;
    released = true;
    keepaliveHolds -= 1;
    if (keepaliveHolds > 0) return;
    clearInterval(keepaliveTimer);
    keepaliveTimer = null;
    keepaliveHolds = 0;
  };
}

// ---------------------------------------------------------------------------
// Surviving the worker's own death
//
// The keepalive above holds the worker open while a run is in flight, but it
// cannot promise to. Chrome still reclaims a worker under memory pressure, on
// a crash, on an update — and when it does, `queue` and the flags beside it go
// with it, because they are plain variables in a context that no longer
// exists. That is what a run stopping after a handful of resumes looked like:
// not an error anywhere, just a list with forty jobs still on it and nothing
// left alive to read them.
//
// So the run is written down. The job list is already in storage, and a job
// there with a link and no reading is exactly a job still owed one — the queue
// rebuilds from that and never has to be stored twice. All that is kept beside
// it is whether a run is on, and what it was told to do.
//
// An alarm is what brings the worker back. A timer dies with the worker that
// set it; an alarm is held by Chrome and wakes the worker to deliver it, so a
// run cut off mid-list carries on within the minute whether or not anything
// else happens in the browser. `storage.session` rather than `local` on
// purpose: a run should outlive its worker, not the browser it was started in.
// ---------------------------------------------------------------------------

const RUN_ALARM = "run-watchdog";

async function setRun(patch) {
  const { run } = await chrome.storage.session.get("run");
  await chrome.storage.session.set({ run: { ...(run || {}), ...patch } });
}

async function markRunActive() {
  await setRun({ active: true, visitEnabled, saveEnabled });
  // One minute is the floor Chrome allows, and it is the worst case for how
  // long a cut-off run lies still — the keepalive is what makes that rare.
  chrome.alarms.create(RUN_ALARM, { periodInMinutes: 1 });
}

async function markRunDone() {
  await setRun({ active: false });
  await chrome.alarms.clear(RUN_ALARM);
}

// Puts back whatever the last worker did not live to finish.
//
// Safe to call at any moment: while a run is still draining there is nothing
// to put back, and with nothing owed it closes the run out rather than leaving
// an alarm firing for no one.
async function resumeRun() {
  const { run } = await chrome.storage.session.get("run");
  // A plan between two of its steps owes no job, and still has to be woken to
  // start the next one.
  const plan = await getPlanRun();
  const planOn = plan?.status === "running";
  if (!run?.active && !planOn) {
    await chrome.alarms.clear(RUN_ALARM);
    return;
  }
  if (draining) return;

  const { jobs = [] } = await chrome.storage.local.get("jobs");
  const owed = jobs.filter((job) => job.href && !job.detail && !queued.has(job.key));
  if (!owed.length) {
    if (planOn) pumpPlan();
    else await markRunDone();
    return;
  }

  // A fresh worker has no controller and no flags — both came from the START
  // this run is a continuation of.
  if (!runAbort) beginRun();
  visitEnabled = run.visitEnabled !== false;
  saveEnabled = run.saveEnabled !== false;

  console.log(`[jobright] resuming a run its worker did not finish — ${owed.length} job(s) still owed`);
  for (const job of owed) enqueue(job);
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RUN_ALARM) detached("resuming the run", resumeRun());
});

// Whatever started this worker — an alarm, the panel opening, a message from a
// feed tab — the first thing it does is find out what it inherited.
detached("reading what this worker inherited", resumeRun());

// ---------------------------------------------------------------------------
// Remote only
//
// Only remote jobs are bid on. The boards' own searches ask for remote where
// they can, but none of them can be taken at its word: Jobright's feed is
// whatever its recommendations are, BestJobs and DevJob have no filter at all,
// and Built In's "Fully Remote" lists "Remote or Hybrid" too. So every job is
// checked twice, against what the board says (workplace.js has the rules):
//
//   - its card, as it arrives: the work-type label the board printed on it
//     (job.workplace), its title, its location. A card that says hybrid or
//     on-site is dropped like a duplicate — never stored, never listed, never
//     opened. That is most of them, and it costs nothing.
//   - its posting, once read: the page's own work-type field and structured
//     data (detail.workplace), and what the description requires ("3 days a
//     week in the office"). A job that turns out not to be remote is shown as
//     such and is neither written for nor saved.
//
// A job nothing speaks for either way is kept: it came from a remote search.
// ---------------------------------------------------------------------------

const Workplace = globalThis.BidbotWorkplace;

const cardVerdict = (job) =>
  Workplace.verdict({ labels: job.workplace, title: job.title, location: job.location });

const postingVerdict = (job, detail) =>
  Workplace.verdict({
    labels: [...[].concat(job.workplace || []), ...[].concat(detail.workplace || [])],
    title: job.title,
    location: job.location,
    description: detail.descriptionText
  });

// What the panel shows for a job dropped at its posting.
const notRemoteOf = (verdict) => ({ workplace: verdict.workplace, via: verdict.via, text: verdict.text });

// ---------------------------------------------------------------------------
// Country only
//
// Remote is not the same as remote from here. The same remote search returns
// "Berlin, Germany · Remote" — remote inside Germany, for people already
// living there — beside "Europe · Remote", which a candidate in Bucharest can
// actually take. A profile with `onlyCountry` set keeps the second kind and
// drops the first, checked in the same two places the remote rule is:
//
//   - its card, as it arrives: the place the board printed on it and the
//     place its title sets off. Dropped before the collector is asked, so no
//     link is opened and no generation is spent.
//   - its posting, once read: sentences that bind where the holder must live
//     ("you must be based in Germany"), and nothing else the description
//     happens to mention.
//
// A job that names Europe, the EU, EMEA or anywhere is open to the country
// and is kept. A job that names no place at all is kept too — the board's own
// search is left to speak for it. See country.js for the rules.
// ---------------------------------------------------------------------------

const Country = globalThis.BidbotCountry;

// The profile a job will be written with decides the country, so a plan whose
// steps route to different profiles filters each step by its own.
const countryOf = async (job) => {
  const profile = await profileForJob(job);
  return { country: String(profile?.onlyCountry || "").trim(), strict: Boolean(profile?.strictCountry) };
};

const cardCountry = async (job) =>
  Country.verdict({ ...(await countryOf(job)), location: job.location, title: job.title });

const postingCountry = async (job, detail) =>
  Country.verdict({
    ...(await countryOf(job)),
    location: job.location,
    title: job.title,
    description: detail.descriptionText
  });

// What the panel shows for a job dropped for its country.
const notCountryOf = (verdict) => ({
  country: verdict.country,
  strict: verdict.strict,
  place: verdict.place,
  matched: verdict.matched,
  kind: verdict.kind,
  via: verdict.via,
  text: verdict.text
});

// ---------------------------------------------------------------------------
// Stage one: the duplicate filter
//
// Every card the feed finds is a candidate. The collector is asked about it
// before anything else happens, and only a company this applicant has not
// applied to is stored, shown in the list, and passed to the work queue below.
// A company already applied to is dropped outright — never stored, never
// listed, and above all never fetched, so no link is opened and no generation
// is ever spent on it.
//
// This is its own queue rather than a step inside drain(), because the two run
// at completely different speeds. A /get-item call is a localhost round trip;
// a visit is a page load plus a generation. Tying the list to the slow queue
// would fill it one row every half-minute instead of as fast as the feed finds
// cards.
//
// A collector that cannot be reached at all does not answer the question, so
// the filter waits for it rather than guessing. Guessing "new" is what let a
// run started before the backend was up apply to the same company twice: every
// check failed, every card went through, and by the time the slow queue got to
// saving them the backend was up and took them all.
//
// The collector only knows what has been saved, and a job takes minutes to
// reach it. Left at that, every card of one company that arrives before the
// first is saved reads as new, and all of them get generated and saved. So the
// first card through claims its company, and the claim drops the others here,
// for the same price as the collector saying no. A claim is held until the job
// is saved, when the collector takes over, and let go if the job fails, so the
// company can be tried again. It rides on the stored job, because the worker
// can be taken mid-run and the jobs still owed have to keep theirs.
// ---------------------------------------------------------------------------

// The same function as backend/src/db.js, which explains it. Keep them equal.
const LEGAL_FORM = /[\s,.]+(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|gmbh|plc|ag|sa|bv|pty|pvt|private|lp|llp)\.?$/;

function companyKey(name) {
  const plain = String(name || "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim();
  let core = plain
    .replace(/\s*\([^)]*\)$/, "")
    .replace(/^the\s+/, "")
    .replace(/&/g, " and ");
  // "Foo Co., Ltd." ends in two of them.
  for (let last = null; last !== core; ) {
    last = core;
    core = core.replace(LEGAL_FORM, "");
  }
  return core.replace(/[^\p{L}\p{N}]+/gu, "") || plain;
}

const claimed = new Set(); // applicant + company of every job holding its company
let claimsLoaded = null;

const loadClaims = () =>
  (claimsLoaded ??= chrome.storage.local.get("jobs").then(({ jobs = [] }) => {
    for (const job of jobs) if (job.claim) claimed.add(job.claim);
  }));

// Scoped to the applicant like the collector's own rule: a list kept across a
// switch of profile says nothing about the new applicant. A card with no
// company has nothing to claim.
async function claimOf(job) {
  const company = companyKey(job.company);
  if (!company) return null;
  const profile = await profileForJob(job);
  return `${String(profile?.applicant || "").trim().toLowerCase()}␟${company}`;
}

const checkQueue = [];
const checked = new Set(); // candidates ever filtered, so a re-scan cannot re-ask
let checking = false;
let acceptedCount = 0;
// Why the collector cannot be reached, while the filter is waiting on it.
let collectorDown = null;
const CHECK_RETRY_MS = 5000;

function enqueueCheck(job) {
  if (!job?.key || checked.has(job.key)) return;
  checked.add(job.key);
  checkQueue.push(job);
  detached("the candidate filter", drainChecks());
}

async function drainChecks() {
  if (checking) return;
  checking = true;
  const release = holdWorker();

  try {
    await loadClaims();
    await getPlanRun();

    while (checkQueue.length) {
      const signal = runSignal();
      if (signal?.aborted) break;

      // The list is full — or, in a plan, the step's cap is reached; further
      // candidates are not worth asking about.
      if (acceptedCount >= acceptLimit()) {
        checkQueue.length = 0;
        break;
      }

      const job = checkQueue.shift();
      // In a plan, which step and title found it and which profile it is
      // written with — set before the claim, which is scoped to that
      // profile's applicant.
      await stampJob(job);

      // Hybrid or on-site by its own card. Asked before anything else: it
      // needs no collector and no claim, and a job that is not remote must
      // not hold its company against one that is.
      const card = cardVerdict(job);
      if (card.remote === false) {
        notRemoteCount++;
        await note(job, "notRemote");
        console.log(`[jobright] not remote (${card.workplace}, ${card.via} "${card.text}"): ${job.title} — ${job.company || "?"}`);
        queueStatus();
        continue;
      }

      // Remote, but remote inside another country. Asked here for the same
      // reason: a job nobody in this country may hold must not hold its
      // company against one they may.
      const where = await cardCountry(job);
      if (where.allowed === false) {
        notCountryCount++;
        await note(job, "notCountry");
        console.log(`[jobright] not ${where.country} (${where.via} "${where.text}"): ${job.title} — ${job.company || "?"}`);
        queueStatus();
        continue;
      }

      // No company on the card. The collector requires one for both the
      // duplicate check and the save, so with saving on, a resume for this
      // job would be written and then refused. It is dropped here, before
      // anything is spent on it.
      if (saveEnabled && !companyKey(job.company)) {
        await note(job, "failed", "no company on the posting, so it cannot be saved");
        console.log(`[jobright] no company: ${job.title} — ${job.href}`);
        queueStatus();
        continue;
      }

      // This company is already spoken for in this run. Asked first, because
      // it holds with saving off and with the collector down.
      const claim = await claimOf(job);
      if (claim && claimed.has(claim)) {
        skippedCount++;
        await note(job, "duplicates");
        queueStatus();
        continue;
      }

      // Only meaningful while saving is on: with it off the collector holds
      // nothing, so every candidate is new.
      const check = saveEnabled
        ? await checkExisting(job, signal)
        : { ok: true, exists: false };

      if (check.stopped) {
        checked.delete(job.key);
        checkQueue.unshift(job);
        break;
      }

      // No answer at all: the backend is down or still starting. The job goes
      // back to the front and is asked about again once it answers.
      if (check.unreachable) {
        checkQueue.unshift(job);
        if (!collectorDown) console.warn(`[jobright] duplicate check paused: ${check.error}`);
        collectorDown = check.error;
        queueStatus();
        // Without a run there is no Stop to end the wait, so the job stays at
        // the front for the next Start instead.
        if (!signal) break;
        try {
          await wait(CHECK_RETRY_MS, signal);
        } catch {
          break; // stopped while waiting
        }
        continue;
      }

      if (collectorDown) {
        collectorDown = null;
        console.log("[jobright] collector is answering again — duplicate checks resumed");
        queueStatus();
      }

      // This applicant has already applied to this company. The card is
      // dropped here, which is the whole point of asking before the visit
      // queue rather than inside it: nothing is fetched and nothing is spent.
      if (check.exists) {
        skippedCount++;
        await note(job, "duplicates");
        queueStatus();
        continue;
      }

      // A card with no link can never be worked, so it holds nothing against
      // one that can.
      if (claim && job.href) {
        claimed.add(claim);
        job.claim = claim;
      }

      acceptedCount++;
      await addJob(job);
      broadcast({ type: "JOB_ADDED", job });
      await countAccepted(job);

      // A check that failed rides along, so the panel can say the job was
      // saved without a working duplicate check.
      enqueue(check.error ? { ...job, checkError: check.error } : job);
      tellFeed({ type: "ACCEPTED", count: feedAcceptedCount() });
    }
  } finally {
    release();
    checking = false;
    // Only meaningful while the filter is running and waiting on it.
    collectorDown = null;
    queueStatus();
    pumpPlan();
  }
}

// Tells the feed tab how many candidates have survived the filter, so it knows
// whether it still needs to scroll for more.
async function tellFeed(message) {
  if (feedTabId === null) return;
  await chrome.tabs.sendMessage(feedTabId, message).catch(() => {});
}

function enqueue(job) {
  if (!visitEnabled || !job?.href || queued.has(job.key)) return;
  queued.add(job.key);
  queue.push(job);
  detached("the visit queue", drain());
}

function broadcast(message) {
  // Only the panel listens; it is closed most of the time, and "no receiving
  // end" is the expected outcome, not an error.
  chrome.runtime.sendMessage(message).catch(() => {});
}

function queueStatus(extra = {}) {
  broadcast({
    type: "DETAIL_STATUS",
    status: {
      draining,
      pending: queue.length,
      visited: visitedCount,
      saved: savedCount,
      skipped: skippedCount,
      notRemote: notRemoteCount,
      notCountry: notCountryCount,
      accepted: acceptedCount,
      checking: checkQueue.length,
      collectorDown,
      generated: generatedCount,
      ...extra
    }
  });
}

// ---------------------------------------------------------------------------
// The daily resume cap and token use
//
// Every resume written counts against its applicant's day — from a plan, a
// run started with Start, or Manual mode alike — and once the day's cap is
// reached no more are written for that applicant until local midnight. Jobs
// are still collected and filtered; nothing is saved for them, so a later run
// picks them up. OpenAI's `usage` from every answer is added to the day and to
// the run's history entry. Tokens are recorded, not capped.
// ---------------------------------------------------------------------------

const DEFAULT_RESUME_CAP = 150;
const USAGE_DAYS_KEPT = 31;

// The local calendar day, YYYY-MM-DD: the cap starts again at local midnight.
function dayKey(ms = Date.now()) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const applicantOf = (profile) => String(profile?.applicant || "").trim() || "(no applicant)";
const emptyTokens = () => ({ prompt: 0, completion: 0, total: 0 });

async function getUsageDays() {
  const { usageDays = {} } = await chrome.storage.local.get("usageDays");
  return usageDays;
}

const dayIn = (days, key = dayKey()) => {
  const day = (days[key] ??= { resumes: {}, tokens: emptyTokens() });
  day.applications ??= {};
  return day;
};

// Read, change and write one at a time: the queue and Manual mode can both
// finish a resume at the same moment.
let usageChain = Promise.resolve();
function updateToday(change) {
  const next = usageChain.then(async () => {
    const days = await getUsageDays();
    change(dayIn(days));
    const kept = Object.keys(days).sort().slice(-USAGE_DAYS_KEPT);
    await chrome.storage.local.set({ usageDays: Object.fromEntries(kept.map((k) => [k, days[k]])) });
  });
  usageChain = next.catch(() => {});
  return next;
}

async function usageToday() {
  return { date: dayKey(), ...dayIn(await getUsageDays()) };
}

// Where a profile's applicant stands today.
async function capFor(profile) {
  const cap = (await getAutomation()).resumeCap;
  const applicant = applicantOf(profile);
  const count = (await usageToday()).resumes[applicant] || 0;
  return { applicant, cap, count, reached: count >= cap };
}

const capText = (c) => `${c.applicant} has reached today's cap of ${c.cap} resumes`;

// What a job gets instead of a resume once its applicant's cap is reached.
const cappedResume = (c, then) => ({
  ok: false,
  capped: true,
  applicant: c.applicant,
  cap: c.cap,
  error: `${capText(c)} — ${then}`
});

function tokensOf(usage) {
  const prompt = Number(usage?.prompt_tokens) || 0;
  const completion = Number(usage?.completion_tokens) || 0;
  return { prompt, completion, total: Number(usage?.total_tokens) || prompt + completion };
}

function addTokens(into, t) {
  into.prompt += t.prompt;
  into.completion += t.completion;
  into.total += t.total;
}

// One answer's tokens, added to the day and, for a job in a run, to its run.
async function countTokens(usage, job = null) {
  if (!usage) return;
  const t = tokensOf(usage);
  await updateToday((day) => addTokens(day.tokens, t));
  if (job) await noteTokens(job, t);
}

// Applications submitted today, per applicant: the application cap's count.
async function applicationsToday(applicant) {
  return (await usageToday()).applications[String(applicant || "").trim() || "(no applicant)"] || 0;
}

async function countApplication(applicant) {
  const who = String(applicant || "").trim() || "(no applicant)";
  await updateToday((day) => {
    day.applications[who] = (day.applications[who] || 0) + 1;
  });
}

async function countResume(profile) {
  const applicant = applicantOf(profile);
  await updateToday((day) => {
    day.resumes[applicant] = (day.resumes[applicant] || 0) + 1;
  });
}

// ---------------------------------------------------------------------------
// Retries in a plan run
//
// Nobody is watching a plan run to press Start again, so a failure that is the
// moment's and not the job's is tried again before the job is given up on: no
// response at all, OpenAI saying it is busy (429) or failing on its side
// (5xx), a posting tab that never finished loading. Three more tries, after
// these waits. A run started from the panel is not held up: its failures are
// shown at once, as before.
//
// After the last try the job is left as it is — nothing reached the collector,
// so /get-item still says it is missing and a later run picks it up.
// ---------------------------------------------------------------------------

const RETRY_DELAYS_MS = [30 * 1000, 2 * 60 * 1000, 5 * 60 * 1000];

const waitText = (ms) => (ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`);

// `attempt` returns a result: { ok, error, transient, stopped }. Returns the
// first that is not transient, or the last one, its error saying the job was
// left for a later run.
async function withRetries(job, signal, what, attempt) {
  for (let tries = 0; ; tries++) {
    const result = await attempt();
    if (!result?.transient || result.stopped || signal?.aborted) return result;
    if (!planOn(await getPlanRun())) return result;
    if (tries >= RETRY_DELAYS_MS.length) {
      return { ...result, error: `${result.error} — tried ${tries + 1} times; left for a later run` };
    }
    const delay = RETRY_DELAYS_MS[tries];
    console.warn(`[jobright] ${what} for "${job.title}" failed (${result.error}) — trying again in ${waitText(delay)}`);
    await note(job, "retries");
    queueStatus({ current: `${job.title} — ${what} failed, trying again in ${waitText(delay)}` });
    try {
      await wait(delay, signal);
    } catch {
      return { ok: false, stopped: true, error: STOPPED };
    }
  }
}

// A posting tab that did not load: its load timed out, or Chrome is showing
// its own error page (no connection, DNS) where the page should be.
const tabDidNotLoad = (message) => /timed out loading|showing error page|ERR_[A-Z_]+/i.test(message);

// Writes a job's resume. In a plan run, an answer that fails its profile's
// quality rules is written once more, the failures listed after the job
// description and master resume; failing again, it is saved held for review,
// the failures its reasons. A run started from the panel only shows them.
async function writeResume(job, detail, signal, profile) {
  const generate = (corrections) =>
    withRetries(job, signal, corrections ? "writing the resume again" : "writing the resume", () =>
      generateResume(profile, detail, signal, { corrections })
    );

  const first = await generate(null);
  await countTokens(first.usage, job);
  if (!first.ok || !first.gate?.length || !planOn(await getPlanRun())) return first;

  await note(job, "regenerated");
  queueStatus({ current: `${job.title} — writing resume again: ${first.gate.length} rule(s) broken` });
  const second = await generate(first.gate);
  await countTokens(second.usage, job);
  if (second.stopped) return second;
  if (second.ok) {
    return second.gate?.length
      ? { ...second, regenerated: first.gate, hold: second.gate }
      : { ...second, regenerated: first.gate };
  }
  // No second answer came: the first is kept, held.
  return { ...first, regenerated: first.gate, hold: [...first.gate, `writing it again failed: ${second.error}`] };
}

async function drain() {
  if (draining) return;
  draining = true;
  const release = holdWorker();
  queueStatus();

  try {
    while (queue.length && visitEnabled) {
      const signal = runSignal();
      if (signal?.aborted) break;

      const job = queue.shift();
      queueStatus({ current: job.title });

      // The filter's answer can be old by now: a job kept across a Stop, one a
      // Manual save got to first, or one whose worker was taken after the save
      // but before the result was stored. Asked again here, while saying no
      // still costs nothing. Past this point it is only the slow work: open,
      // read, generate, save.
      if (saveEnabled) {
        const check = await checkExisting(job, signal);
        if (check.stopped) {
          queue.unshift(job);
          break;
        }
        if (check.exists) {
          skippedCount++;
          await note(job, "duplicates");
          const detail = { ok: true, duplicate: true };
          await updateJob(job.key, { detail });
          broadcast({ type: "JOB_DETAIL", key: job.key, detail });
          continue;
        }
      }

      const detail = await withRetries(job, signal, "reading the posting", async () => {
        try {
          return await visitJob(job, signal);
        } catch (err) {
          if (wasStopped(err)) return { ok: false, stopped: true };
          const error = err?.message || String(err);
          return { ok: false, error, transient: tabDidNotLoad(error) };
        }
      });

      // Remote only, once more on the posting itself. A job that turns out
      // hybrid or on-site is reported and goes no further: no resume is
      // written for it and nothing is sent.
      if (detail.ok && !detail.isLinkedIn) {
        const posting = postingVerdict(job, detail);
        if (posting.remote === false) {
          detail.notRemote = notRemoteOf(posting);
          notRemoteCount++;
          await note(job, "notRemote");
        }
      }

      // Country only, once more on the posting. A card that said Europe and a
      // description that says the holder must live in Germany is reported the
      // same way: no resume is written and nothing is sent.
      if (detail.ok && !detail.isLinkedIn && !detail.notRemote) {
        const where = await postingCountry(job, detail);
        if (where.allowed === false) {
          detail.notCountry = notCountryOf(where);
          notCountryCount++;
          await note(job, "notCountry");
        }
      }

      // Only non-LinkedIn jobs are saved — a LinkedIn origin ends the pass at
      // the closed tab, with nothing read and nothing sent.
      if (saveEnabled && detail.ok && !detail.isLinkedIn && !detail.notRemote && !detail.notCountry) {
        queueStatus({ current: `${job.title} — writing resume` });
        const profile = await profileForJob(job);
        const cap = profile && (await capFor(profile));
        if (!profile) {
          detail.resume = { ok: false, error: `the profile "${job.profileName}" this job was routed to is no longer saved` };
        } else if (cap.reached) {
          detail.resume = cappedResume(cap, "not written; a later run picks this job up");
        } else {
          detail.resume = await writeResume(job, detail, signal, profile);
          if (detail.resume.ok) await countResume(profile);
        }
        if (detail.resume.ok) {
          generatedCount++;
          await note(job, "generated");
        }

        // Nothing is sent unless the resume actually built. A job that fails
        // here is deliberately left unsaved rather than stored half-done —
        // which also means /get-item still reports it missing, so the next
        // run picks it up and tries again.
        if (detail.resume.ok) {
          detail.save = await withRetries(job, signal, "saving", () => saveJob(job, detail, signal, profile));
          if (detail.save.ok) savedCount++;
          // The duplicate check that let this job through did not answer
          // cleanly — worth surfacing, but not worth withholding the job over.
          if (job.checkError) detail.save.checkError = job.checkError;
        }
      }

      // A job interrupted mid-read is not a result. Leave the record clean and
      // put it back at the front so a later Start picks it up where it left
      // off, rather than storing a half-reading.
      // Interrupted during the read, or during its POST — either way there is
      // no complete result to store.
      // It stays in `queued` — it is still spoken for, just back at the front.
      if (detail.stopped || detail.resume?.stopped || detail.save?.stopped) {
        queue.unshift(job);
        break;
      }

      // Nothing reached the collector, so nothing stands for this company any
      // more and a later card may have it.
      if (saveEnabled && !detail.save?.ok && !detail.save?.duplicate) {
        claimed.delete(job.claim);
        job.claim = null;
      }

      // The run's history: saved, or why not.
      if (detail.save?.ok) await noteApplyHost(job, detail.apply);
      // A plan step with Apply on: the saved job joins the application
      // queue, or its held list while the record waits for review.
      if (detail.save?.ok && job.apply && job.runId && planOn(await getPlanRun())) {
        const profile = await profileForJob(job);
        const queued = await applier.enqueue(job, detail, { applicant: profile?.applicant || "" });
        if (queued.ok) detail.application = { id: queued.id, held: !!queued.held };
      }
      if (detail.save?.ok && detail.resume?.hold) await note(job, "held", detail.resume.hold.join("; "));
      else if (detail.save?.ok) await note(job, "saved");
      else if (!detail.ok) await note(job, "failed", detail.error || "the posting could not be read");
      else if (detail.resume?.capped) await noteCapped(job, detail.resume);
      else if (detail.resume && !detail.resume.ok && !detail.resume.skipped) await note(job, "failed", detail.resume.error);
      else if (detail.resume?.skipped) await note(job, "failed", detail.resume.error);
      else if (detail.save && !detail.save.ok && !detail.save.duplicate) await note(job, "failed", detail.save.error);
      else if (detail.save?.duplicate) await note(job, "duplicates");

      visitedCount++;
      await updateJob(job.key, { detail, claim: job.claim });
      broadcast({ type: "JOB_DETAIL", key: job.key, detail });

      // Politeness toward jobright.ai for having opened a page. Duplicates
      // never reach this queue, so every job here did open one — except one
      // whose description came with the list.
      if (queue.length && !signal?.aborted && !detail.fromList) await sleep(DETAIL_GAP_MS);
    }
  } finally {
    release();
    draining = false;
    queueStatus({ drained: true });
    pumpPlan();
  }
}

// POSTs one job to the local collector. Never throws: a save failure is a
// reportable outcome shown against that job in the panel, not something that
// should stop the queue.
// Both endpoints are reached the same way, so the request itself lives here.
// Two things should make it give up: a dead localhost port that would hang it
// open and stall the queue, and the user pressing Stop.
async function postJson(url, body, signal) {
  const timeout = AbortSignal.timeout(SAVE_TIMEOUT_MS);
  const abort = signal ? AbortSignal.any([timeout, signal]) : timeout;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: abort
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null; // not JSON; the status still tells us what happened
  }
  return { res, data };
}

function describeFetchError(err, url) {
  return err?.name === "TimeoutError" || err?.name === "AbortError"
    ? `no response in ${SAVE_TIMEOUT_MS / 1000}s`
    : `${err?.message || err} — is ${url} running?`;
}

// Asks the collector whether this applicant has already applied to this
// company.
//
// Company and applicant are the whole key. Not the job title: a second role at
// a company already applied to is the same company written to twice, and one
// application per company per person is the rule. A different applicant is a
// different key, so the same company is still open to them.
//
// Only the exact answer { code: 200, msg: "already exist" } drops the job.
// Any other answer — a different code, a different message, a non-200 — is
// treated as "not a duplicate", so the check failing open can never silently
// cost you a job. No reply at all is different: it comes back `unreachable`,
// and the caller waits for the collector rather than guessing.
async function checkExisting(job, signal) {
  try {
    const profile = await profileForJob(job);
    const { res, data } = await postJson(
      CHECK_ENDPOINT,
      {
        company: job.company,
        job_title: job.title,
        user: profile?.countryName || "",
        profile: profile?.applicant || ""
      },
      signal
    );

    // Answered, but not with a verdict: goes ahead, with the reason shown.
    if (!res.ok) {
      return { ok: false, exists: false, error: `HTTP ${res.status} ${res.statusText} from ${CHECK_ENDPOINT}` };
    }

    const exists = data?.code === 200 && data?.msg === "already exist";
    return { ok: true, exists };
  } catch (err) {
    if (signal?.aborted) return { ok: false, stopped: true, exists: false };
    return { ok: false, exists: false, unreachable: true, error: describeFetchError(err, CHECK_ENDPOINT) };
  }
}

// ---------------------------------------------------------------------------
// Building the resume document
//
// The resume template — one file per style in RESUME_STYLES, picked under
// ChatGPT setting — carries only the layout. Every word comes from the answer:
// the header from CONTACT, the summary, the skills lines, one job block per
// EXPERIENCE entry drawn from the template's first job block as the pattern,
// one edu-item per EDUCATION entry and one cert-item per CERTIFICATIONS entry
// the same way. 3 to 7 roles is the expected range; any count builds. With no
// certifications, the template's cert-section is removed.
//
// The template renders itself in a browser from a `resume` global. What is
// built here is the same output with the data already baked in and every
// <script> removed, so the stored document is static: no JavaScript, nothing
// to load, prints and converts to PDF anywhere. Editing the template edits the
// resume — no code change needed.
// ---------------------------------------------------------------------------

// One entry per style that has actually been used, so switching styles mid-run
// does not re-read a file that was already read.
const templateCache = new Map();

// An unknown style — a value stored by an older build, or one whose file was
// removed — falls back to the default rather than failing the job. Losing the
// chosen layout is a much smaller loss than losing the resume.
//
// An added style is read from storage every time rather than cached, so
// replacing it with a new file takes effect on the very next job.
async function loadTemplate(style) {
  if (!Object.hasOwn(RESUME_STYLES, style)) {
    const custom = (await getCustomStyles())[style];
    if (custom?.html) return custom.html;
  }

  const key = Object.hasOwn(RESUME_STYLES, style) ? style : DEFAULT_RESUME_STYLE;
  if (templateCache.has(key)) return templateCache.get(key);

  const file = RESUME_STYLES[key];
  // A file missing from the extension folder rejects with "Failed to fetch"
  // rather than answering 404 — typically the templates were moved and the
  // extension is still running the code from before.
  const unreadable = `could not read ${file} — check it exists, then reload the extension in chrome://extensions`;
  let res;
  try {
    res = await fetch(chrome.runtime.getURL(file));
  } catch {
    throw new Error(unreadable);
  }
  if (!res.ok) throw new Error(unreadable);

  const text = await res.text();
  templateCache.set(key, text);
  return text;
}

// Model output is text of unknown shape going into a document that gets stored
// and rendered elsewhere. Escaping it is what keeps a stray "<" from breaking
// the markup — or worse, closing a tag and injecting into the page.
const escapeHtml = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// Escaped text with one exception: bold. A prompt may ask for keywords in
// <strong> (the EU prompts do), and a model may write **markdown bold** — both
// come out as <strong>. Only the four exact escaped tags are turned back into
// markup, so a tag with any attribute, or any other tag, stays visible text.
// Each string is balanced on its own: an opening tag left open is closed at its
// end, and a closing tag with nothing open stays as text.
const EMPHASIS_TAG = /&lt;(\/?)(strong|b)&gt;/gi;

function richText(s) {
  const marked = String(s).replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>");
  const escaped = escapeHtml(marked);

  const open = [];
  let out = "";
  let last = 0;
  for (const m of escaped.matchAll(EMPHASIS_TAG)) {
    out += escaped.slice(last, m.index);
    last = m.index + m[0].length;
    const tag = m[2].toLowerCase();
    if (!m[1]) {
      open.push(tag);
      out += `<${tag}>`;
    } else if (open.includes(tag)) {
      // Closes everything opened inside it too, so the markup always nests.
      while (open.length) {
        const top = open.pop();
        out += `</${top}>`;
        if (top === tag) break;
      }
    } else {
      out += m[0];
    }
  }
  out += escaped.slice(last);
  while (open.length) out += `</${open.pop()}>`;
  return out;
}

// One role's block: from <div class="job"> through its bullet list and the
// closing tag after it. Every block in the template matches; the first one is
// the pattern each role is drawn from, and all of them are replaced.
const JOB_BLOCK_RE =
  /<div[^>]*class="job"[^>]*>[\s\S]*?<ul[^>]*data-exp="\d+"[^>]*>[\s\S]*?<\/ul>\s*<\/div>/g;

// Replaces the text inside the first element carrying `cls` among its classes,
// whatever its tag. Returns the input unchanged when there is no such element,
// so a style that leaves one out (FS-2 has no .title) simply does not show it.
const fillClass = (html, cls, inner) =>
  html.replace(
    new RegExp(`(<(\\w+)[^>]*class="(?:[^"]*\\s)?${cls}(?:\\s[^"]*)?"[^>]*>)[\\s\\S]*?(<\\/\\2>)`),
    (_m, open, _tag, close) => `${open}${inner}${close}`
  );

// Index just past the closing tag of the element that opens at `start`,
// counting nested elements of the same tag — an edu-item in SF-1 holds a div
// of its own — or -1 if it never closes.
function elementEnd(html, start) {
  const tag = /^<(\w+)/.exec(html.slice(start, start + 20))[1];
  const re = new RegExp(`<${tag}\\b|<\\/${tag}>`, "gi");
  re.lastIndex = start;
  let depth = 0;
  for (let m; (m = re.exec(html)); ) {
    depth += m[0][1] === "/" ? -1 : 1;
    if (depth === 0) return m.index + m[0].length;
  }
  return -1;
}

// Every outermost element carrying `cls` among its classes, as {start, end}.
function findByClass(html, cls) {
  const items = [];
  const re = new RegExp(`<\\w+[^>]*class="(?:[^"]*\\s)?${cls}(?:\\s[^"]*)?"[^>]*>`, "g");
  for (let m; (m = re.exec(html)); ) {
    const end = elementEnd(html, m.index);
    if (end === -1) break;
    items.push({ start: m.index, end });
    re.lastIndex = end;
  }
  return items;
}

// Same idea as the job blocks: the first element with class `cls` is the
// pattern, `fill` makes one copy of it per entry, and every element with that
// class is replaced by the copies. Returns null when the template has none,
// so the caller can keep what it has.
function repeatByClass(html, cls, entries, fill) {
  const items = findByClass(html, cls);
  if (!items.length) return null;

  const { start } = items[0];
  const end = items[items.length - 1].end;
  const pattern = html.slice(start, items[0].end);
  const indent = html.slice(html.lastIndexOf("\n", start) + 1, start);

  const out = entries.map((e) => fill(pattern, e)).join(`\n${indent}`);
  return html.slice(0, start) + out + html.slice(end);
}

// "Bachelor of Science (B.S.), Business Data Analytics".
const degreeText = (d) => [d.degree, d.field].filter(Boolean).join(", ");

// The school's first .degree line is itself a pattern: one copy per degree
// earned there, each on its own line under the school. A school listed with
// no degree loses the line rather than showing the template's sample.
const fillEducation = (html, entries) =>
  repeatByClass(html, "edu-item", entries, (pattern, e) => {
    let h = pattern;
    h = fillClass(h, "school", escapeHtml(e.school));
    h = fillClass(h, "year", escapeHtml(e.year));
    return e.degrees.length
      ? repeatByClass(h, "degree", e.degrees, (line, d) => fillClass(line, "degree", escapeHtml(degreeText(d)))) ?? h
      : removeByClass(h, "degree");
  });

// A cert-item holding a .cert-name gets the name there; one that is just the
// name (DE-1's list item) gets it directly.
const fillCertifications = (html, certs) =>
  repeatByClass(html, "cert-item", certs, (pattern, name) =>
    fillClass(pattern, /class="cert-name"/.test(pattern) ? "cert-name" : "cert-item", escapeHtml(name))
  );

// Drops every element with class `cls`, and the line it sat on if it leaves
// that line blank.
function removeByClass(html, cls) {
  for (const { start, end } of findByClass(html, cls).reverse()) {
    const lineStart = html.lastIndexOf("\n", start - 1);
    const before = html.slice(lineStart + 1, start);
    html = /^\s*$/.test(before) ? html.slice(0, lineStart) + html.slice(end) : html.slice(0, start) + html.slice(end);
  }
  return html;
}

const bulletsHtml = (bullets) => bullets.map((b) => `      <li>${richText(b)}</li>`).join("\n");

function jobHtml(pattern, entry, index) {
  let html = pattern;
  html = fillClass(html, "company", escapeHtml(entry.company));
  html = fillClass(html, "role", escapeHtml(entry.role));
  if (/class="location"/.test(html)) {
    html = fillClass(html, "location", escapeHtml(entry.location));
    html = fillClass(html, "dates", escapeHtml(entry.dates));
    // One of the two missing: drop the separator so neither dangles.
    if (!entry.location || !entry.dates) html = html.replace(/<span class="sep">[\s\S]*?<\/span>/, "");
  } else {
    // A style whose meta line is one element gets both in it.
    html = fillClass(html, "meta", escapeHtml([entry.location, entry.dates].filter(Boolean).join(" | ")));
  }
  return html.replace(
    /(<ul[^>]*data-exp=")\d+("[^>]*>)[\s\S]*?(<\/ul>)/,
    (_m, head, tail, close) =>
      entry.bullets.length
        ? `${head}${index}${tail}\n${bulletsHtml(entry.bullets)}\n    ${close}`
        : `${head}${index}${tail}${close}`
  );
}

// A contact entry that is a profile link rather than text. Shown as a short
// label ("LinkedIn") rather than the whole URL, as the templates always did.
const isLink = (s) => /^https?:\/\//i.test(s) || /^(www\.)?[\w-]+\.(com|io|dev|me)\//i.test(s);

const siteOf = (url) => (/linkedin\.com/i.test(url) ? "LinkedIn" : /github\.com/i.test(url) ? "GitHub" : null);
const bareUrl = (url) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");

function linkHtml(url, label = siteOf(url) || bareUrl(url)) {
  const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  return `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
}

// What a contact entry is, for a style that labels each one ("Email: …"): a
// link by its site, an email by its @, a phone by being all digits and
// punctuation, and anything else the location — the one free-text entry.
function contactLabel(s) {
  if (isLink(s)) return siteOf(s) || "Website";
  if (s.includes("@")) return "Email";
  if (/^[\d\s()+.-]+$/.test(s) && (s.match(/\d/g) || []).length >= 7) return "Phone";
  return "Location";
}

// CONTACT is [name, headline title, ...the rest of the header line]. The rest
// goes on the template's contact line, in the order given, joined with the
// separator the template already uses there. A style with a second
// "contact links" line (DA-1) gets the links there instead. A contact line
// holding a <span class="key"> (FS-1) labels every entry with a copy of it —
// "Email: …", "Location: …" — and a link then shows its address, since the
// label already names the site.
function fillContact(html, contact) {
  const [name, title, ...rest] = contact;

  if (name) {
    html = html.replace(
      /(<h1[^>]*class="name"[^>]*>)[\s\S]*?(<\/h1>)/,
      (_m, open, close) => `${open}${escapeHtml(name)}${close}`
    );
    html = html.replace(
      /(<title>)[\s\S]*?(<\/title>)/,
      (_m, open, close) => `${open}${escapeHtml(title ? `${name} - ${title}` : name)}${close}`
    );
  }
  if (title) html = fillClass(html, "title", escapeHtml(title));

  if (!rest.length) return html;

  const contactRe = /(<p[^>]*class="contact"[^>]*>)([\s\S]*?)(<\/p>)/;
  const linksRe = /(<p[^>]*class="contact links"[^>]*>)([\s\S]*?)(<\/p>)/;
  const sep = html.match(contactRe)?.[2].match(/<span class="sep">[\s\S]*?<\/span>/)?.[0] ||
    '<span class="sep">|</span>';
  const key = html.match(contactRe)?.[2].match(/<span class="key">[\s\S]*?<\/span>/)?.[0];

  const entryHtml = (s) => {
    if (!key) return isLink(s) ? linkHtml(s) : escapeHtml(s);
    const label = key.replace(/>[\s\S]*?</, `>${escapeHtml(contactLabel(s))}<`);
    return `${label}: ${isLink(s) ? linkHtml(s, bareUrl(s)) : escapeHtml(s)}`;
  };

  const splitLinks = linksRe.test(html);
  const main = rest.filter((s) => !splitLinks || !isLink(s)).map(entryHtml);

  html = html.replace(contactRe, (_m, open, _inner, close) => `${open}\n    ${main.join(sep)}\n  ${close}`);
  if (splitLinks) {
    const links = rest.filter(isLink).map(entryHtml);
    html = html.replace(linksRe, (_m, open, _inner, close) => `${open}${links.join(sep)}${close}`);
  }
  return html;
}

// Mirrors what the template's own script does, so the baked output matches
// what a browser would have rendered: text before the first ":" is the label.
//
// The colon is its own <span> rather than the tail of the label, which is what
// lets SF-1 put it in a column of its own so every colon lines up. Inline —
// which is how DE-1 renders it — label, colon and value still read as one
// "Label: a, b, c", so the split costs that style nothing.
function skillsHtml(lines) {
  return lines
    // "**Languages & Frameworks:** Java" — the template bolds the label itself,
    // so markdown bold is only noise here.
    .map((line) => String(line).replace(/\*\*/g, "").trim())
    .map((line) => {
      const i = String(line).indexOf(":");
      if (i === -1) return `    <p>${escapeHtml(line)}</p>`;
      const label = escapeHtml(String(line).slice(0, i));
      const rest = escapeHtml(String(line).slice(i + 1).trim());
      return (
        `    <p><span class="label">${label}</span>` +
        `<span class="colon">:</span> ${rest}</p>`
      );
    })
    .join("\n");
}

function buildResumeHtml(template, data) {
  const warnings = [];

  // Every script goes: the data is baked into the markup, the template's
  // renderer has nothing left to do, and a stored document with no JavaScript
  // in it is a much safer thing to hand around. First, so none of the regexes
  // below can match something written inside that renderer.
  let html = template.replace(/<script\b[^>]*>[\s\S]*?<\/script>\s*/gi, "");

  html = html.replace(
    /(<p[^>]*id="summary"[^>]*>)([\s\S]*?)(<\/p>)/,
    (_m, open, _inner, close) => `${open}${richText(data.SUMMARY)}${close}`
  );

  html = html.replace(
    /(<div[^>]*id="skills"[^>]*>)([\s\S]*?)(<\/div>)/,
    (_m, open, _inner, close) => `${open}\n${skillsHtml(data.SKILLS)}\n  ${close}`
  );

  if (data.CONTACT.length) html = fillContact(html, data.CONTACT);
  else warnings.push("no CONTACT in the answer — header kept from the template");

  const count = data.EXPERIENCE.length;
  if (count < 3 || count > 7) warnings.push(`${count} role(s) in EXPERIENCE — expected 3 to 7`);
  data.EXPERIENCE.forEach((e, i) => {
    if (!e.company || !e.role || !e.location || !e.dates) {
      warnings.push(`role ${i + 1} is missing its company, title, location or dates`);
    }
    if (!e.bullets.length) warnings.push(`no bullets for role ${i + 1}${e.company ? ` (${e.company})` : ""}`);
  });

  if (data.EDUCATION.length) {
    // Said out loud: a school that arrives with no degree builds without one,
    // and that is otherwise easy to miss until the PDF is read.
    data.EDUCATION.forEach((e, i) => {
      if (!e.degrees.length) warnings.push(`no degree for school ${i + 1}${e.school ? ` (${e.school})` : ""}`);
    });
    const filled = fillEducation(html, data.EDUCATION);
    if (filled) html = filled;
    else warnings.push('template has no <div class="edu-item"> — education kept from the template');
  } else {
    warnings.push("no EDUCATION in the answer — education kept from the template");
  }

  // Unlike education, none is a normal answer — plenty of resumes have no
  // certifications — so the section goes rather than keeping the template's
  // sample ones.
  if (data.CERTIFICATIONS.length) {
    const filled = fillCertifications(html, data.CERTIFICATIONS);
    if (filled) html = filled;
    else warnings.push('template has no class="cert-item" — certifications left out');
  } else {
    html = removeByClass(removeByClass(html, "cert-section"), "cert-item");
  }

  const blocks = [...html.matchAll(JOB_BLOCK_RE)];
  if (blocks.length) {
    // Everything from the first job block to the end of the last is replaced
    // by one copy of the first per role, indented as the first one was.
    const first = blocks[0];
    const last = blocks[blocks.length - 1];
    const start = first.index;
    const end = last.index + last[0].length;
    const indent = html.slice(html.lastIndexOf("\n", start) + 1, start);
    const jobs = data.EXPERIENCE.map((e, i) => jobHtml(first[0], e, i)).join(`\n\n${indent}`);
    html = html.slice(0, start) + jobs + html.slice(end);
  } else {
    // A style added from a file that predates job blocks: no pattern to copy,
    // so its own employer lines stay and only the bullets are filled, by slot.
    warnings.push('template has no <div class="job"> block — employer lines kept from the template');
    html = html.replace(/(<ul[^>]*data-exp="(\d+)"[^>]*>)([\s\S]*?)(<\/ul>)/g, (_m, open, n, _inner, close) => {
      const bullets = data.EXPERIENCE[Number(n)]?.bullets || [];
      return bullets.length ? `${open}\n${bulletsHtml(bullets)}\n    ${close}` : `${open}${close}`;
    });
  }

  return { html, warnings };
}


// ---------------------------------------------------------------------------
// Reading the model's answer
//
// The answer is JavaScript source, in the shape of the template's data.js:
//
//   const resume = { "CONTACT": […], "SUMMARY": …, "SKILLS": […],
//                    "EXPERIENCE": [[company, title, location, dates, …bullets]],
//                    "CERTIFICATIONS": [name, …],
//                    "EDUCATION": [[school, [[degree, field], …], year]] };
//   const coverletter = "…";
//
// It is *parsed*, never run. MV3 forbids eval and new Function outright, and
// running text a model wrote would be a bad idea even where it is allowed.
// So the two declarations are located and read as literals.
//
// Models are not disciplined about this, so the scanner tolerates what they
// actually emit: fences with prose either side, comments, bare keys, single
// quotes, apostrophes inside single quotes, typographic quotes, trailing
// commas, a comma dropped between two strings, `undefined`, and "a" + "b"
// concatenation.
//
// What it will not do is invent an answer that has no resume object in it.
// That is a prompt problem rather than a parsing one, and the error says so in
// as many words — the two get fixed in different places.
// ---------------------------------------------------------------------------

const ESCAPES = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0" };

// What can open a string, and what closes it. The typographic pairs are here
// because models slip into smart quotes when a value reads like prose, and a
// curly quote is not worth losing a job over.
const QUOTES = {
  '"': '"',
  "'": "'",
  "`": "`",
  "“": "”",
  "‘": "’"
};

// Bare words a model writes where JSON needs a value.
const BARE_VALUES = {
  true: "true",
  false: "false",
  null: "null",
  undefined: "null",
  NaN: "null",
  Infinity: "null"
};

// `//` and `/* */`, wherever the source is scanned. Skipping them is not
// cosmetic: a comment like "// Jane's summary" inside the object would
// otherwise open a string on the apostrophe and swallow the rest of the
// answer. Returns the index just past the comment, or -1 if there is none.
function skipComment(src, i) {
  if (src[i] !== "/") return -1;
  if (src[i + 1] === "/") {
    const nl = src.indexOf("\n", i + 2);
    return nl === -1 ? src.length : nl;
  }
  if (src[i + 1] === "*") {
    const close = src.indexOf("*/", i + 2);
    return close === -1 ? src.length : close + 2;
  }
  return -1;
}

// A single quote is ambiguous: models write 'the company's team' and mean an
// apostrophe, not a terminator. So inside single quotes a closing quote only
// counts where a string could actually end.
function closesValue(src, i) {
  // Spaces and tabs only. A newline is itself an end — a single-quoted string
  // cannot span lines in valid JS, so a quote at end of line is a terminator
  // even with no punctuation after it.
  let k = i + 1;
  while (k < src.length && (src[k] === " " || src[k] === "\t")) k++;
  return k >= src.length || ",}];:\n\r".includes(src[k]);
}

// Reads the string literal starting at `start` and returns its value plus the
// index of the closing quote.
function readStringLiteral(src, start) {
  const open = src[start];
  const close = QUOTES[open] ?? open;
  const ambiguous = open === "'";
  let value = "";

  for (let i = start + 1; i < src.length; i++) {
    const c = src[i];

    if (c === "\\") {
      const n = src[++i];
      if (n === "u") {
        value += String.fromCharCode(parseInt(src.slice(i + 1, i + 5), 16));
        i += 4;
      } else if (n === "x") {
        value += String.fromCharCode(parseInt(src.slice(i + 1, i + 3), 16));
        i += 2;
      } else if (n !== "\n") {
        value += ESCAPES[n] ?? n; // \" \' \` \\ \/ and anything unrecognised
      }
      continue;
    }

    if (c === close && (!ambiguous || closesValue(src, i))) return { value, end: i };

    value += c;
  }
  throw new Error("unterminated string in the model's answer");
}

// Matches the bracket at `start`, stepping over strings and comments — a brace
// inside either must not throw the count off.
function findMatchingBracket(src, start) {
  let depth = 0;

  for (let i = start; i < src.length; i++) {
    const past = skipComment(src, i);
    if (past !== -1) {
      i = past - 1;
      continue;
    }

    const c = src[i];
    if (QUOTES[c]) {
      i = readStringLiteral(src, i).end;
      continue;
    }
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      if (--depth === 0) return i;
    }
  }
  return -1;
}

// A JS object literal is not quite JSON. This rewrites the differences models
// actually produce, in one string-aware pass so nothing inside a string is
// touched.
function normalizeToJson(src) {
  let out = "";
  let i = 0;

  while (i < src.length) {
    const past = skipComment(src, i);
    if (past !== -1) {
      i = past;
      continue;
    }

    const c = src[i];

    if (QUOTES[c]) {
      const first = readStringLiteral(src, i);
      let text = first.value;
      i = first.end + 1;

      // "a" + "b": JSON has no concatenation, so fold it away here.
      for (;;) {
        let k = i;
        while (k < src.length && /\s/.test(src[k])) k++;
        if (src[k] !== "+") break;
        k++;
        while (k < src.length && /\s/.test(src[k])) k++;
        if (!QUOTES[src[k]]) break;

        const next = readStringLiteral(src, k);
        text += next.value;
        i = next.end + 1;
      }

      out += JSON.stringify(text); // re-emits as a valid JSON string

      // "a"\n"b": a string followed straight by another is a dropped comma —
      // models lose one at the end of a line — so put it back.
      let k = i;
      while (k < src.length && /\s/.test(src[k])) k++;
      if (QUOTES[src[k]]) out += ",";
      continue;
    }

    // A bare word is a key when a colon follows; otherwise it is a value like
    // true/false/null — or undefined/NaN, which JSON cannot hold at all.
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < src.length && /[\w$]/.test(src[j])) j++;
      const word = src.slice(i, j);

      let k = j;
      while (k < src.length && /\s/.test(src[k])) k++;

      out += src[k] === ":" ? JSON.stringify(word) : BARE_VALUES[word] ?? word;
      i = j;
      continue;
    }

    if (c === ",") {
      let k = i + 1;
      while (k < src.length && /\s/.test(src[k])) k++;
      if (src[k] === "}" || src[k] === "]") {
        i++; // trailing comma
        continue;
      }
    }

    out += c;
    i++;
  }
  return out;
}

function parseObjectLiteral(literal) {
  try {
    return JSON.parse(literal);
  } catch {
    try {
      return JSON.parse(normalizeToJson(literal));
    } catch {
      return null;
    }
  }
}

// A fence around the whole answer, or one buried in prose either side of it.
const stripFence = (raw) => {
  const whole = raw.match(/^\s*```(?:js|javascript|json)?\s*\r?\n([\s\S]*?)\r?\n?```\s*$/i);
  if (whole) return whole[1];
  const inner = raw.match(/```(?:js|javascript|json)?\s*\r?\n([\s\S]*?)```/i);
  return inner ? inner[1] : raw;
};

// Index just past `<name> =`, or -1. Covers const/let/var, `export const`, and
// the `window.` / `globalThis.` forms models reach for.
function declarationValueAt(src, name) {
  const re = new RegExp(
    "(?:^|[;\\s])(?:(?:const|let|var)\\s+|(?:window|globalThis|self)\\s*\\.\\s*)?" +
      name +
      "\\s*=\\s*",
    "m"
  );
  const m = re.exec(src);
  if (!m) return -1;
  let i = m.index + m[0].length;
  while (i < src.length && /\s/.test(src[i])) i++;
  return i;
}

function parseModelAnswer(raw) {
  const src = stripFence(String(raw));

  let coverletter = null;
  const ci = declarationValueAt(src, "coverletter");
  if (ci !== -1 && QUOTES[src[ci]]) {
    coverletter = readStringLiteral(src, ci).value.trim() || null;
  }

  let data = null;
  let declared = false;

  const ri = declarationValueAt(src, "resume");
  if (ri !== -1 && src[ri] === "{") {
    declared = true;
    const end = findMatchingBracket(src, ri);
    if (end !== -1) data = parseObjectLiteral(src.slice(ri, end + 1));
  }

  // Tolerated: the whole answer is a bare object rather than a declaration.
  if (!data && !declared) {
    const trimmed = src.trim();
    if (trimmed.startsWith("{")) data = parseObjectLiteral(trimmed);
  }

  if (!data) {
    // The prompt's screening answer: not a malformed reply, so say what the
    // model gave as its reason rather than blaming the prompt's format.
    const si = declarationValueAt(src, "skip");
    if (!declared && si !== -1 && QUOTES[src[si]]) {
      const reason = readStringLiteral(src, si).value.trim();
      throw new Error(
        `the model skipped this job: "${reason}" — if the description has no such requirement, generate again`
      );
    }

    // Two different problems, fixed in two different places, so they get two
    // different messages.
    throw new Error(
      declared
        ? "found `const resume` but could not read its object"
        : "the answer has no `const resume = { … }` — the prompt has to ask for it"
    );
  }

  if (typeof data.SUMMARY !== "string" || !data.SUMMARY.trim()) {
    throw new Error("the answer has no SUMMARY string");
  }

  // A cover letter written as a key of the object instead of its own const.
  if (!coverletter && typeof data.coverletter === "string") {
    coverletter = data.coverletter.trim() || null;
  }

  const strings = (a) =>
    Array.isArray(a) ? a.filter((s) => typeof s === "string").map((s) => s.trim()).filter(Boolean) : [];

  // Each role is [company, title, location, dates, ...bullets]; split here so
  // the builder and the panel read named parts, not positions.
  // Positional: a blank field keeps its place, so "" for the dates cannot
  // pull the first bullet into the dates slot.
  const fields = (a) => (Array.isArray(a) ? a.map((s) => (typeof s === "string" ? s.trim() : "")) : []);

  const EXPERIENCE = (Array.isArray(data.EXPERIENCE) ? data.EXPERIENCE : []).map((entry) => {
    const parts = fields(entry);
    // The older shape put both in one "location | dates" string. Recognised
    // by that separator and by what follows being a sentence, not a date.
    if (/\s\|\s/.test(parts[2] || "") && (parts[3] || "").length > 40) {
      const [location, dates] = parts[2].split(/\s\|\s/);
      parts.splice(2, 1, location.trim(), dates.trim());
    }
    const [company = "", role = "", location = "", dates = "", ...bullets] = parts;
    return { company, role, location, dates, bullets: bullets.filter(Boolean) };
  });

  // [degree, field] -> { degree, field }; a bare string is a degree alone.
  const degreeOf = (d) =>
    Array.isArray(d) ? { degree: fields(d)[0] || "", field: fields(d)[1] || "" } : { degree: String(d).trim(), field: "" };

  // A period: "2016", "2015 – 2018", "Aug 2016", "Expected May 2027",
  // "2019 - Present" — short, with a year or "present" in it. Also a bare
  // number, which a model may write for a year.
  const isPeriod = (v) =>
    typeof v === "number" ||
    (typeof v === "string" && v.trim().length <= 30 && /\b(?:19|20)\d{2}\b|\bpresent\b/i.test(v));

  // Each school is [school, [[degree, field], ...], year]. Models drift from
  // that, so the parts are found by what they are rather than where they sit:
  // the school is the first string, the period is the last item that reads as
  // one, and everything else is a degree — a [degree, field] pair, a list of
  // them, or a plain "degree" string. That reads the intended shape and also
  // [school, [d, f], [d, f], year], [school, year, [[d, f]]] and the older
  // [school, "degree", year].
  const EDUCATION = (Array.isArray(data.EDUCATION) ? data.EDUCATION : []).map((entry) => {
    const parts = Array.isArray(entry) ? [...entry] : [];
    const school = typeof parts[0] === "string" ? parts.shift().trim() : "";
    let at = -1;
    for (let i = parts.length - 1; i >= 0; i--) {
      if (isPeriod(parts[i])) {
        at = i;
        break;
      }
    }
    // Nothing reads as a date: fall back to where the shape puts it, the last
    // item, when that is a string after at least one degree.
    if (at === -1 && parts.length >= 2 && typeof parts[parts.length - 1] === "string") at = parts.length - 1;
    const year = at === -1 ? "" : String(parts.splice(at, 1)[0]).trim();

    const degrees = [];
    for (const p of parts) {
      if (Array.isArray(p) && p.some(Array.isArray)) degrees.push(...p.filter(Array.isArray));
      else if (Array.isArray(p) || (typeof p === "string" && p.trim())) degrees.push(p);
    }
    return {
      school,
      degrees: degrees.map(degreeOf).filter((d) => d.degree || d.field),
      year
    };
  });

  return {
    CONTACT: strings(data.CONTACT),
    SUMMARY: data.SUMMARY.trim(),
    SKILLS: strings(data.SKILLS),
    EXPERIENCE,
    EDUCATION,
    CERTIFICATIONS: strings(data.CERTIFICATIONS),
    coverletter
  };
}
// ---------------------------------------------------------------------------
// Resume generation
//
// Runs only for jobs /get-item said it does not have. Like the POSTs, this is
// made from the service worker: the key never touches the page, and there is
// no CORS to satisfy.
// ---------------------------------------------------------------------------

const OPENAI_ENDPOINT = "https://api.openai.com/v1/chat/completions";
// Generation is much slower than a localhost round trip, so it gets its own
// budget rather than the 10s the collector calls use.
const GENERATE_TIMEOUT_MS = 120000;

// A request that got no response at all — a dropped connection, a DNS blip, a
// VPN reconnecting — is tried again before the job is given up on. An HTTP
// error is a response and is not retried: a bad key or model stays bad.
const OPENAI_NETWORK_RETRIES = 2;
const OPENAI_RETRY_DELAY_MS = 3000;

// {{FULL_NAME}}, {{EMAIL}} and the like: the holes a template leaves for the
// applicant to fill, in the two texts that end up on the resume.
const PLACEHOLDER_RE = /\{\{[A-Z0-9_]+\}\}/g;
const PLACEHOLDER_FIELDS = { masterResume: "master resume", fixedSummary: "fixed summary" };

function unfilledPlaceholders(profile) {
  return Object.entries(PLACEHOLDER_FIELDS)
    .map(([key, field]) => ({ field, tokens: [...new Set(String(profile?.[key] || "").match(PLACEHOLDER_RE) || [])] }))
    .filter((u) => u.tokens.length);
}

// `corrections`, when given, are the quality failures of an earlier answer
// for this job: listed after the job description and master resume, so the
// prompt goes out unchanged.
async function generateResume(profile, detail, signal, { corrections = null } = {}) {
  if (!profile.apiKey) {
    return { ok: false, skipped: true, error: "no API key set — open ChatGPT setting on the Generate tab" };
  }
  // The model is given the readable text, not the markup: the HTML is chrome
  // it would have to pay tokens to ignore. The markup still goes to job_des.
  const description = detail.descriptionText;
  if (!description) {
    return { ok: false, skipped: true, error: "no description was read from the page" };
  }

  // A template's {{FULL_NAME}} left in place would go to the model and come
  // back on the resume an employer reads. Refused before any request is made.
  const unfilled = unfilledPlaceholders(profile);
  if (unfilled.length) {
    return {
      ok: false,
      error:
        `the ${unfilled.map((u) => `${u.field} still has ${u.tokens.join(", ")}`).join("; ")} — ` +
        "fill them in under Settings → ChatGPT setting and Save"
    };
  }

  let template;
  try {
    template = await loadTemplate(profile.resumeStyle);
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }

  const timeout = AbortSignal.timeout(GENERATE_TIMEOUT_MS);
  const abort = signal ? AbortSignal.any([timeout, signal]) : timeout;

  // The prompt goes out exactly as it was typed — nothing is appended to it.
  // The user message carries the two inputs, each under its own heading so the
  // model cannot mistake the candidate's resume for part of the job posting.
  // With no master resume set, the job description goes out on its own.
  const masterResume = (profile.masterResume || "").trim();
  const inputs = masterResume
    ? `=== JOB DESCRIPTION ===\n${description}\n\n=== MASTER RESUME ===\n${masterResume}`
    : description;
  const userContent = corrections?.length ? `${inputs}\n\n${Quality.correctionsText(corrections)}` : inputs;
  if (!masterResume) {
    console.warn("[jobright] no master resume set in ChatGPT setting — sending the job description only");
  }

  const messages = [
    { role: "system", content: profile.prompt },
    { role: "user", content: userContent }
  ];

  // Every outgoing request, logged in full, every time.
  //
  // This lands in the *service worker's* console, not the page's and not the
  // panel's: chrome://extensions → Jobright Live Feed → "Inspect views:
  // service worker".
  //
  // The API key is deliberately absent. It travels as an Authorization header
  // rather than in the body, and a console log is the easiest thing in the
  // world to screenshot into a bug report.
  // The model goes in the header line as text, not only inside the object —
  // it should be readable without expanding anything, and it survives a copy
  // out of the console.
  console.log(`[jobright] → OpenAI request · ${profile.model}`, { model: profile.model, messages });
  console.log("[jobright]   system message:\n" + messages[0].content);
  console.log("[jobright]   user message:\n" + messages[1].content);

  try {
    let res;
    for (let attempt = 1; ; attempt++) {
      try {
        res = await fetch(OPENAI_ENDPOINT, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${profile.apiKey}`
          },
          body: JSON.stringify({
            model: profile.model,
            // No response_format here: JSON mode would force a bare JSON object,
            // and the answer wanted is JavaScript source carrying two declarations.
            messages
          }),
          signal: abort
        });
        break;
      } catch (err) {
        if (abort.aborted || !isNetworkError(err) || attempt > OPENAI_NETWORK_RETRIES) throw err;
        console.warn(`[jobright] could not reach OpenAI (${err.message}) — retry ${attempt} of ${OPENAI_NETWORK_RETRIES}`);
        // Stop or the overall timeout ends the wait, and the catch below
        // reports whichever it was.
        await wait(OPENAI_RETRY_DELAY_MS * attempt, abort);
      }
    }

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }

    if (!res.ok) {
      // OpenAI puts the useful part in error.message; the status alone is
      // rarely enough to tell a bad key from a bad model name.
      const detailMsg = data?.error?.message || res.statusText;
      // Busy or failing on OpenAI's side: worth another try later. A 4xx
      // otherwise — a bad key, an unknown model — stays as it is.
      const transient = res.status === 429 || res.status >= 500;
      return { ok: false, error: `HTTP ${res.status} — ${detailMsg}`, transient };
    }

    const text = data?.choices?.[0]?.message?.content?.trim();

    // The reply, verbatim. Not asked for, but the request on its own only
    // tells you half of why a job failed to parse — remove this line if the
    // console gets too noisy.
    console.log("[jobright] ← OpenAI answer:\n" + (text || "(empty)"));

    // What the answer cost, counted whatever became of it.
    const usage = data?.usage ?? null;

    if (!text) return { ok: false, error: "the model returned an empty answer", usage };

    let parsed;
    try {
      parsed = parseModelAnswer(text);
    } catch (err) {
      // Keep the raw answer on the result so a malformed reply can be read in
      // the panel instead of only being described.
      return { ok: false, error: err.message, raw: text, usage };
    }

    // A pinned summary replaces the model's before anything is built, so the
    // page, the panel and the PDF all show the same text.
    const fixedSummary = String(profile.fixedSummary || "").trim();
    if (fixedSummary) parsed.SUMMARY = fixedSummary;
    const rules = Quality.parseRules(profile).rules;

    // Built, then held to the quality gate: the profile's rules,
    // placeholders, the fixed summary. What is done about a failure is the
    // caller's to decide.
    const assemble = (answer) => {
      const { html, warnings } = buildResumeHtml(template, answer);
      if (!answer.coverletter) warnings.push("no coverletter in the answer");
      const gate = Quality.checkAnswer(answer, rules, {
        fixedSummary,
        summaryPlaced: !fixedSummary || html.includes(richText(fixedSummary)),
        coverletter: answer.coverletter
      });
      return { html, warnings, gate };
    };

    let built = assemble(parsed);

    // Bullets under the fewest words go back on their own to be lengthened,
    // and the resume is built and checked again with the rewrites that pass.
    // `raw` stays the model's answer as it came.
    let total = usage;
    let lengthening = null;
    if (Quality.shortBullets(parsed, rules).length) {
      const fix = await lengthenShortBullets(profile, parsed, rules, signal);
      total = sumUsage(total, fix.usage);
      if (fix.stopped) return { ok: false, stopped: true, error: STOPPED, usage: total };
      if (fix.lengthened.length) {
        parsed = fix.parsed;
        built = assemble(parsed);
      }
      if (fix.error) built.warnings.push(`short bullets not lengthened: ${fix.error}`);
      lengthening = { lengthened: fix.lengthened, kept: fix.kept };
    }

    return {
      ok: true,
      html: built.html,
      coverletter: parsed.coverletter,
      data: parsed,
      raw: text,
      warnings: built.warnings,
      model: data?.model || profile.model,
      usage: total,
      gate: built.gate,
      ...(lengthening ? { lengthened: lengthening.lengthened, notLengthened: lengthening.kept } : {})
    };
  } catch (err) {
    if (signal?.aborted) return { ok: false, stopped: true, error: STOPPED };
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    return {
      ok: false,
      error: timedOut
        ? `no answer in ${GENERATE_TIMEOUT_MS / 1000}s`
        : isNetworkError(err)
          ? `could not reach OpenAI (${err.message}) — check the internet connection, VPN, proxy or firewall`
          : `${err?.message || err}`,
      transient: timedOut || isNetworkError(err)
    };
  }
}

// ---------------------------------------------------------------------------
// Lengthening short bullets (see quality.js)
//
// One small request with only the short bullets, each beside its role; what
// is still short after it — a rewrite that fell short or failed its check —
// gets one more. Any failure keeps the bullets as they were: the gate then
// lists them, as it did before. Stop ends it like the answer it belongs to.
// ---------------------------------------------------------------------------

const LENGTHEN_TIMEOUT_MS = 90000;
const LENGTHEN_ROUNDS = 2;

// Two answers' usage as one, for the day's and the run's token counts.
function sumUsage(a, b) {
  if (!b) return a;
  if (!a) return b;
  const t = (u, k) => Number(u?.[k]) || 0;
  return {
    prompt_tokens: t(a, "prompt_tokens") + t(b, "prompt_tokens"),
    completion_tokens: t(a, "completion_tokens") + t(b, "completion_tokens"),
    total_tokens: t(a, "total_tokens") + t(b, "total_tokens")
  };
}

async function lengthenShortBullets(profile, parsed, rules, signal) {
  let current = parsed;
  let usage = null;
  const lengthened = [];
  let kept = [];
  for (let round = 1; round <= LENGTHEN_ROUNDS; round++) {
    const items = Quality.shortBullets(current, rules);
    if (!items.length) break;
    const messages = Quality.lengthenMessages(items, rules);
    console.log(`[jobright] → OpenAI lengthen · ${profile.model} · ${items.length} short bullet(s)`, { model: profile.model, messages });

    const timeout = AbortSignal.timeout(LENGTHEN_TIMEOUT_MS);
    const abort = signal ? AbortSignal.any([timeout, signal]) : timeout;
    let text;
    try {
      const res = await fetch(OPENAI_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${profile.apiKey}` },
        body: JSON.stringify({ model: profile.model, messages }),
        signal: abort
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      usage = sumUsage(usage, data?.usage ?? null);
      if (!res.ok) return { parsed: current, lengthened, kept, usage, error: `HTTP ${res.status} — ${data?.error?.message || res.statusText}` };
      text = String(data?.choices?.[0]?.message?.content || "").trim();
    } catch (err) {
      if (signal?.aborted) return { stopped: true, usage };
      const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
      return { parsed: current, lengthened, kept, usage, error: timedOut ? `no answer in ${LENGTHEN_TIMEOUT_MS / 1000}s` : err?.message || String(err) };
    }
    console.log("[jobright] ← OpenAI lengthen answer:\n" + (text || "(empty)"));
    if (!text) return { parsed: current, lengthened, kept, usage, error: "the answer came back empty" };

    let applied;
    try {
      applied = Quality.applyLengthened(current, items, text, rules);
    } catch (err) {
      return { parsed: current, lengthened, kept, usage, error: err.message };
    }
    current = applied.parsed;
    lengthened.push(...applied.lengthened);
    kept = applied.kept;
  }
  return { parsed: current, lengthened, kept, usage };
}

// fetch() rejects with a bare TypeError when no response arrives at all —
// "Failed to fetch" in Chrome — which on its own does not say which request.
const isNetworkError = (err) =>
  err?.name === "TypeError" && /failed to fetch|networkerror|load failed/i.test(err.message);

// ---------------------------------------------------------------------------
// Test connection
//
// A fixed, minimal round trip to OpenAI — one user message, no prompt and no
// master resume involved — so a key and model can be checked from the panel
// directly, before Save and before a real job is ever spent on finding out
// the key is wrong. Takes apiKey/model as given rather than reading the saved
// profile, because the point is to test what is currently typed.
// ---------------------------------------------------------------------------

const TEST_MESSAGE =
  "Hello, GPT. can you receive this message? if you received data, reply OK or not reply NOT";
// ---------------------------------------------------------------------------
// An open question on an application form ("Why do you want to join us?"),
// answered from the job description and the two resumes (design decision 12).
// The request carries no applicant detail and no stored answer: only the
// question, the posting, the tailored resume, the master resume and the
// field's length limit.
// ---------------------------------------------------------------------------

const ANSWER_TIMEOUT_MS = 60000;

async function generateAnswer(profile, { question, limit, description, tailored, master }, job = null) {
  if (!profile?.apiKey) return { ok: false, error: "no API key set" };
  const max = Math.max(50, Math.min(Number(limit) || 1500, 4000));
  const messages = [
    {
      role: "system",
      content: [
        "You write the candidate's answer to one question on a job application form.",
        "Use only facts found in the resumes and the job description below; claim nothing else.",
        `Plain text in the first person, no greeting or sign-off, at most ${max} characters.`
      ].join(" ")
    },
    {
      role: "user",
      content: [
        `Question: ${question}`,
        `Length limit: ${max} characters`,
        "",
        "Job description:",
        String(description || "").slice(0, 12000),
        "",
        "Tailored resume:",
        String(tailored || "").slice(0, 12000),
        "",
        "Master resume:",
        String(master || "").slice(0, 12000)
      ].join("\n")
    }
  ];
  try {
    const res = await fetch(OPENAI_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${profile.apiKey}` },
      body: JSON.stringify({ model: profile.model, messages }),
      signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS)
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) return { ok: false, error: `HTTP ${res.status} — ${data?.error?.message || res.statusText}` };
    await countTokens(data?.usage, job?.runId ? { runId: job.runId, pair: job.pair } : null);
    const text = String(data?.choices?.[0]?.message?.content || "").trim();
    return text ? { ok: true, text } : { ok: false, error: "the answer came back empty" };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

const TEST_TIMEOUT_MS = 20000;

async function testConnection(apiKey, model) {
  apiKey = String(apiKey || "").trim();
  model = String(model || "").trim();
  if (!apiKey) return { ok: false, error: "no API key given" };
  if (!model) return { ok: false, error: "no model given" };

  console.log(`[jobright] → OpenAI test · ${model}`, { model, message: TEST_MESSAGE });

  try {
    const res = await fetch(OPENAI_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: TEST_MESSAGE }]
      }),
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS)
    });

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null; // not JSON; the status still tells us what happened
    }

    if (!res.ok) {
      const detailMsg = data?.error?.message || res.statusText;
      return { ok: false, error: `HTTP ${res.status} — ${detailMsg}` };
    }

    const reply = data?.choices?.[0]?.message?.content?.trim();
    console.log("[jobright] ← OpenAI test reply:\n" + (reply || "(empty)"));
    if (!reply) return { ok: false, error: "the model returned an empty answer" };

    return { ok: true, reply, model: data?.model || model };
  } catch (err) {
    return {
      ok: false,
      error:
        err?.name === "TimeoutError" || err?.name === "AbortError"
          ? `no response in ${TEST_TIMEOUT_MS / 1000}s`
          : `${err?.message || err}`
    };
  }
}

// ---------------------------------------------------------------------------
// Sending a job to the collector
// ---------------------------------------------------------------------------

// The cover letter goes out wrapped in a <textarea> so it drops straight into
// a form on the other side.
//
// Escaped on the way in. Textarea content is RCDATA: a literal "</textarea>"
// in the letter would close the element early and spill the rest as markup,
// and character references are decoded on parse, so escaping round-trips back
// to the original text.
const wrapCoverLetter = (text) =>
  text ? `<textarea>${escapeHtml(text)}</textarea>` : null;

async function saveJob(job, detail, signal, profile) {
  const payload = {
    job_url: job.href,
    job_des: detail.descriptionHtml,
    resume: detail.resume?.html ?? null,
    coverletter: wrapCoverLetter(detail.resume?.coverletter),
    company: job.company,
    job_title: job.title,
    // Which country tab this lands on in the shared archive. Blank leaves it
    // off every tab there rather than guessing.
    user: profile?.countryName || "",
    // Who applied. Written to the record so the duplicate check above has
    // something to match the next run against.
    profile: profile?.applicant || "",
    // The check was made before the generation, and that can be minutes ago:
    // the collector makes it again, in the same step as the save.
    unique: true,
    // Failed the quality gate twice: filed pending, whatever the tab's
    // Automatic setting, with the reasons shown on the dashboard. Sent only
    // when set, so an ordinary save is the same request as before.
    ...(detail.resume?.hold?.length ? { hold: true, holdReasons: detail.resume.hold } : {})
  };

  try {
    const { res, data } = await postJson(SAVE_ENDPOINT, payload, signal);
    if (res.status === 409 && data?.duplicate) {
      return { ok: false, duplicate: true, status: res.status, error: data.error };
    }
    // The record's id, and whether it waits for review: the application
    // queue needs both.
    return res.ok
      ? { ok: true, status: res.status, id: data?.id ?? null, recordStatus: data?.status || (res.status === 202 ? "pending" : null) }
      : { ok: false, status: res.status, error: `HTTP ${res.status} ${res.statusText}` };
  } catch (err) {
    if (signal?.aborted) return { ok: false, stopped: true, error: STOPPED };
    // No response: tried again in a plan run. If the first POST did land, the
    // collector's unique check answers the retry with 409, which is recorded
    // as a duplicate rather than saved twice.
    return { ok: false, error: describeFetchError(err, SAVE_ENDPOINT), transient: true };
  }
}

// ---------------------------------------------------------------------------
// A job typed in by hand
//
// Manual mode is the queue's pass -- duplicate check, generate, then save --
// with the two things visitJob would have read off the page handed over
// instead. As on the feed, a job the collector already holds stops at the
// check. Nothing here opens a tab or touches the feed, so it can be used
// while a run is streaming, and Stop (which aborts the run signal) does not
// reach it: this pass carries no signal, only generateResume's own timeout.
// ---------------------------------------------------------------------------

// The pasted text, as the markup /save-data stores in job_des. A scraped job
// arrives as the page's own HTML; typed text has none, so its blank lines are
// turned into paragraphs and its single newlines into breaks, escaped first so
// a posting that mentions a tag cannot inject one.
const manualDescriptionHtml = (text) =>
  text
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, "<br>")}</p>`)
    .join("\n");

// One at a time: a second Generate while the first is still with the model
// would spend the key twice on work the panel has nowhere to show.
let manualBusy = false;

async function generateManual(input) {
  const company = String(input?.company || "").trim();
  const title = String(input?.title || "").trim();
  const url = String(input?.url || "").trim();
  const description = String(input?.description || "").trim();

  if (!company || !title || !description) {
    return { ok: false, error: "company, job title and job description are all required" };
  }
  if (manualBusy) return { ok: false, error: "the last one is still being written" };

  manualBusy = true;
  const release = holdWorker();
  try {
    // Asked before the model is, so a company already applied to costs no API
    // call. A check that answers oddly fails open, as on the feed: the job
    // goes ahead and the error is reported beside the result. One that gets no
    // answer stops here — the save would have nowhere to go either.
    const job = { href: url, company, title };
    const check = await checkExisting(job, undefined);
    if (check.unreachable) return { ok: false, error: `${check.error} Nothing was generated.` };
    if (check.exists) return { ok: true, duplicate: true, resume: null, save: null };

    broadcast({ type: "MANUAL_STATUS", stage: "generating" });
    const profile = await getProfile();
    const detail = {
      ok: true,
      descriptionFound: true,
      descriptionText: description,
      descriptionHtml: manualDescriptionHtml(description)
    };

    const cap = await capFor(profile);
    if (cap.reached) {
      return { ok: true, resume: cappedResume(cap, "raise the cap under Settings → Automation, or write it tomorrow"), save: null };
    }
    const resume = await generateResume(profile, detail, undefined);
    await countTokens(resume.usage);
    if (resume.ok) await countResume(profile);
    // Same rule as the queue: nothing is sent unless the resume built, so a
    // failed generation leaves the collector untouched rather than storing a
    // job with no documents against it.
    if (!resume.ok) return { ok: true, resume, save: null, checkError: check.error };
    detail.resume = resume;

    broadcast({ type: "MANUAL_STATUS", stage: "saving" });
    // Deliberately not counted into the queue's tally: that strip reports what
    // the feed run did, and a hand-typed job is not part of one.
    const save = await saveJob(job, detail, undefined, profile);

    return { ok: true, resume, save, duplicate: !!save.duplicate, checkError: check.error };
  } finally {
    release();
    manualBusy = false;
  }
}

// ---------------------------------------------------------------------------
// Opening a job
// ---------------------------------------------------------------------------

// Opened as the feed tab's child so that closing it hands focus back to the
// recommendations list rather than to whatever tab happens to sit next to it.
// The opener is optional — Chrome rejects it if that tab has since closed or
// moved to another window, and the visit is fine without it.
async function createDetailTab(url) {
  const base = { url, active: FOCUS_DETAIL_TABS };

  if (feedTabId !== null) {
    try {
      return await chrome.tabs.create({ ...base, openerTabId: feedTabId });
    } catch {
      feedTabId = null;
    }
  }
  return chrome.tabs.create(base);
}

// What a detail page would have given, for a job whose list already carried
// the description (Himalayas and Greenhouse: their APIs return the whole
// posting).
function prefetchedDetail(job) {
  const { descriptionHtml, descriptionText } = job.prefetched;
  return {
    ok: true,
    url: job.href,
    ready: true,
    isLinkedIn: false,
    originHref: null,
    originText: null,
    descriptionHtml,
    descriptionText,
    descriptionFound: true,
    staleDetailClass: false,
    fromList: true,
    apply: Auto.applyTarget(job.applyUrl ? { kind: "link", url: job.applyUrl } : null, job.href)
  };
}

// Where the posting applies, for the history and later the locator. A board
// that names the original posting (Jobright's "original job post") is taken at
// its word; otherwise the page's own Apply control. A page that cannot say
// leaves the posting's own host.
async function findApply(tabId, job, detail) {
  if (detail.originHref) return Auto.applyTarget({ kind: "link", url: detail.originHref }, job.href);
  const found = await chrome.tabs.sendMessage(tabId, { type: "FIND_APPLY" }).catch(() => null);
  return Auto.applyTarget(found?.ok ? found : null, job.href);
}

async function visitJob(job, signal) {
  if (signal?.aborted) throw new Error(STOPPED);

  // Nothing to open: the description came with the list.
  if (job.prefetched?.descriptionText) return prefetchedDetail(job);

  const tab = await createDetailTab(job.href);

  // Closing the tab is also what unblocks a pending scrape: sendMessage
  // rejects as soon as its receiver is gone, so Stop does not have to wait for
  // the page to answer.
  const closeNow = () => chrome.tabs.remove(tab.id).catch(() => {});
  signal?.addEventListener("abort", closeNow, { once: true });

  try {
    await waitForComplete(tab.id, DETAIL_LOAD_TIMEOUT, signal);
    await ensureContentScript(tab.id, { signal, script: sourceOf(job).script });
    const detail = await chrome.tabs.sendMessage(tab.id, { type: "SCRAPE_DETAIL" });
    if (signal?.aborted) throw new Error(STOPPED);
    if (!detail || typeof detail !== "object") {
      throw new Error("no reading came back from the detail page");
    }
    detail.apply = await findApply(tab.id, job, detail);
    return detail;
  } finally {
    signal?.removeEventListener("abort", closeNow);
    // Closed either way. The spec only calls for closing the tab on a LinkedIn
    // origin, but a tab opened to be read has no reason to outlive the read.
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Bid plans
//
// A plan is an ordered list of steps — a board, the titles to search there, the
// profile to write with or "route by title", a cap on new jobs — run as the
// (step, title) pairs it expands to, one after another, each through
// startFeed exactly as if Start had been pressed with that board and title.
// A pair is over when its board has said its harvest is complete and both
// queues are empty; only then does the next one start, so two pairs never
// share the board tab or the queues.
//
// What is running is written down in storage.session, beside the run the
// watchdog already resumes: a worker taken mid-plan comes back on the next
// alarm, finishes the pair that was running (its jobs are still owed in the
// list) and goes on with the next. Finished pairs are never run again.
//
// A card met under two titles of one step is read once: the filter's
// `checked` set outlives a pair, and /get-item guards across runs.
// ---------------------------------------------------------------------------

// A board that has said nothing for this long, with nothing left in either
// queue, has ended its pair whether or not it said so.
const PAIR_IDLE_MS = 10 * 60 * 1000;
// A history entry is kept per run, the last this many.
const MAX_HISTORY = 60;

// One alarm, for the earliest next slot of any enabled plan.
const PLAN_ALARM = "plan-slot";

const AUTOMATION_DEFAULTS = {
  // No scheduled start while paused; Run now still works.
  paused: false,
  // A slot missed because Chrome was closed or asleep still runs this long
  // after its time.
  graceMinutes: Auto.DEFAULT_GRACE_MINUTES,
  // Resumes written per applicant per local day, at most.
  resumeCap: DEFAULT_RESUME_CAP,
  // Applications submitted per applicant per local day, at most.
  applyCap: Applying.DEFAULT_APPLY_CAP,
  // Routing by region: { EU: { rules: [{ words, profile }], fallback } }.
  routing: {}
};

async function getAutomation() {
  const { automation } = await chrome.storage.local.get("automation");
  return { ...AUTOMATION_DEFAULTS, ...(automation || {}) };
}

async function setAutomation(patch) {
  const next = { ...(await getAutomation()), ...patch };
  next.paused = !!next.paused;
  const grace = Math.trunc(Number(next.graceMinutes));
  next.graceMinutes = Number.isFinite(grace) && grace >= 0 && grace <= 24 * 60 ? grace : Auto.DEFAULT_GRACE_MINUTES;
  const cap = Math.trunc(Number(next.resumeCap));
  next.resumeCap = Number.isFinite(cap) && cap >= 1 && cap <= 10000 ? cap : DEFAULT_RESUME_CAP;
  const applyCap = Math.trunc(Number(next.applyCap));
  next.applyCap = Number.isFinite(applyCap) && applyCap >= 1 && applyCap <= 1000 ? applyCap : Applying.DEFAULT_APPLY_CAP;
  await chrome.storage.local.set({ automation: next });
  await armSchedule();
  return next;
}

async function getPlans() {
  const { plans = [] } = await chrome.storage.local.get("plans");
  return plans.map(Auto.normalizePlan);
}

// What a plan is checked against: the boards, the saved profiles and routing.
async function planContext() {
  const sources = Object.fromEntries(
    Object.entries(SOURCES).map(([key, s]) => [
      key,
      { name: s.name, region: s.region, script: s.script, searchable: sourceUrl(key, "x") !== null }
    ])
  );
  return { sources, profiles: await getSavedProfiles(), routing: (await getAutomation()).routing };
}

const planErrorText = (errors) => errors.map((e) => e.message).join("; ");

async function savePlan(input) {
  const plan = Auto.normalizePlan(input);
  const errors = Auto.validatePlan(plan, await planContext());
  if (errors.length) return { ok: false, errors, error: planErrorText(errors) };

  const plans = await getPlans();
  const i = plans.findIndex((p) => p.id === plan.id);
  const before = i === -1 ? null : plans[i];
  if (i === -1) plans.push(plan);
  else plans[i] = plan;
  await chrome.storage.local.set({ plans });

  // A plan switched on, or given new times, owes nothing for the slots that
  // came before: its schedule counts from now.
  const rescheduled =
    !before || (plan.enabled && !before.enabled) || JSON.stringify(before.schedule) !== JSON.stringify(plan.schedule);
  if (rescheduled) await setScheduleMark(plan.id, Date.now());

  await armSchedule();
  return { ok: true, plan, plans };
}

async function deletePlan(id) {
  const plans = (await getPlans()).filter((p) => p.id !== id);
  await chrome.storage.local.set({ plans });
  const { scheduleMarks = {} } = await chrome.storage.local.get("scheduleMarks");
  delete scheduleMarks[id];
  await chrome.storage.local.set({ scheduleMarks });
  await armSchedule();
  return { ok: true, plans };
}

// Routing for one region, checked against the saved profiles: a rule may only
// send a job to a profile of its own region.
async function saveRouting(region, input) {
  region = region === "EU" ? "EU" : "US";
  const routing = Auto.normalizeRouting(input);
  const errors = Auto.validateRouting(region, routing, await getSavedProfiles());
  if (errors.length) return { ok: false, errors, error: errors.join("; ") };
  const automation = await getAutomation();
  await setAutomation({ routing: { ...automation.routing, [region]: routing } });
  return { ok: true, ...(await automationState()) };
}

const pickAutomation = (patch) =>
  Object.fromEntries(["paused", "graceMinutes", "resumeCap", "applyCap"].filter((k) => patch?.[k] !== undefined).map((k) => [k, patch[k]]));

// Everything the Automation tab shows, in one answer.
async function automationState() {
  const automation = await getAutomation();
  const saved = await getSavedProfiles();
  const run = await getPlanRun();
  const { sources } = await planContext();
  return {
    ok: true,
    plans: await getPlans(),
    paused: automation.paused,
    graceMinutes: automation.graceMinutes,
    resumeCap: automation.resumeCap,
    applyCap: automation.applyCap,
    today: await usageToday(),
    nextStart: await nextScheduledStart(),
    running: planOn(run)
      ? { planId: run.planId, planName: run.planName, index: run.index, pairs: run.pairs.length, startedAt: run.startedAt }
      : null,
    routing: {
      US: Auto.routingFor(automation.routing, "US", saved),
      EU: Auto.routingFor(automation.routing, "EU", saved)
    },
    sources,
    profiles: Object.entries(saved)
      .map(([name, p]) => ({ name, region: p.region === "EU" ? "EU" : "US" }))
      .sort((a, b) => a.name.localeCompare(b.name))
  };
}

// ---- the running plan ------------------------------------------------------

// Mirrored in memory so every reader in this worker shares one object: a
// field changed by one handler is seen by the next without a reload, and each
// write persists that same object.
let planRunCache; // undefined until read in this worker; null when none

async function getPlanRun() {
  if (planRunCache === undefined) {
    const { planRun = null } = await chrome.storage.session.get("planRun");
    if (planRunCache === undefined) planRunCache = planRun;
  }
  return planRunCache;
}

async function setPlanRun(run) {
  planRunCache = run;
  await chrome.storage.session.set({ planRun: run });
}

const planOn = (run) => run?.status === "running";
const currentPair = (run) => (planOn(run) ? run.pairs[run.index] || null : null);
const newRunId = () => `r_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// The profile a job is checked, written and saved with: in a plan, the one its
// step named or routing chose; otherwise the active profile. A saved profile
// holds no API key — there is one key for every profile — so the active one's
// goes with it. Null when the named profile has been deleted since.
async function profileForJob(job) {
  const active = await getProfile();
  if (!job?.profileName) return active;
  const saved = await getSavedProfiles();
  if (!Object.hasOwn(saved, job.profileName)) return null;
  return { ...withDefaults(saved[job.profileName]), apiKey: active.apiKey };
}

// What a job is applied with: its profile (profileForJob — the routed or named
// one in a plan, else the active one), read into the details, preferences and
// stored answers the answer engine uses. Null when that profile is gone.
async function applicationProfile(job) {
  const profile = await profileForJob(job);
  if (!profile) return null;
  return {
    profileName: job?.profileName || null,
    profile,
    details: Applicant.detailsOf(profile),
    preferences: Applicant.preferencesOf(profile),
    answers: Applicant.parseAnswers(profile.storedAnswers).answers
  };
}

// Which run, step and title found a card, and which profile it goes to.
// Stamped once: a card put back after a Stop keeps what it was given.
async function stampJob(job) {
  const record = await getRecord();
  if (!record || job.runId) return;
  job.runId = record.id;
  const run = await getPlanRun();
  const pair = currentPair(run);
  if (!pair) {
    job.pair = 0;
    return;
  }
  const step = run.plan.steps[pair.step];
  job.pair = run.index;
  job.step = pair.step;
  job.apply = step.apply;
  if (step.route) {
    const routed = Auto.routeTitle(job.title, run.routing[soleRegionOf(SOURCES[step.source])]);
    job.profileName = routed.profile;
    job.routeRule = routed.rule;
  } else {
    job.profileName = step.profile;
  }
}

// In a plan the filter stops at the step's cap rather than at the list size.
function acceptLimit() {
  const pair = currentPair(planRunCache);
  return pair ? planRunCache.plan.steps[pair.step].cap : MAX_STORED;
}

// What the board tab is told it has had accepted. A step's cap can be below
// the tab's own limit, so a full step reads as the tab's limit and its harvest
// ends.
function feedAcceptedCount() {
  const pair = currentPair(planRunCache);
  if (!pair) return acceptedCount;
  return acceptedCount >= planRunCache.plan.steps[pair.step].cap ? MAX_STORED : acceptedCount;
}

async function countAccepted(job) {
  await note(job, "accepted");
  const run = await getPlanRun();
  if (!planOn(run) || job.runId !== run.recordId || job.step === undefined) return;
  run.stepAccepted[job.step] = (run.stepAccepted[job.step] || 0) + 1;
  await setPlanRun(run);
}

// The reason a scheduled start or Run now cannot begin, or null.
async function busyReason() {
  // A panel run that went quiet long ago is over, whether or not anything
  // has been round to say so.
  await settleAttended();
  const run = await getPlanRun();
  if (planOn(run)) return `the plan "${run.planName}" is running`;
  const record = await getRecord();
  if (record) return "a run started from the panel is still working";
  if (draining || checking || queue.length || checkQueue.length) return "a run is still working through its jobs";
  return null;
}

async function startPlan(planId, { slot = null, manual = false } = {}) {
  const plan = (await getPlans()).find((p) => p.id === planId);
  if (!plan) return { ok: false, error: "that plan no longer exists" };

  const busy = await busyReason();
  if (busy) return { ok: false, busy: true, error: `${busy} — one run at a time` };

  // Profiles and routing can have changed since the plan was saved.
  const ctx = await planContext();
  const errors = Auto.validatePlan(plan, ctx);
  if (errors.length) return { ok: false, errors, error: planErrorText(errors) };

  // Routing as it is now, kept with the run so an edit mid-plan cannot send
  // half a step one way and half the other.
  const routing = {};
  for (const step of plan.steps) {
    for (const region of regionsOf(SOURCES[step.source])) {
      routing[region] ??= Auto.routingFor(ctx.routing, region, ctx.profiles);
    }
  }

  return launchPlan(plan, { slot, manual, routing });
}

// A Start with several titles (Auto.titlesPlan): a plan nobody saved, with
// one step per title, the active profile and Apply off. The panel's own
// checkboxes go with it, where a saved plan always scrolls, opens and saves.
async function startTitles({ source, titles, options }) {
  // A new Start closes whatever the last one left open.
  if (await getRecord()) await closeRecord("done");
  const profile = await getProfile();
  const plan = Auto.titlesPlan({ source, boardName: SOURCES[source]?.name, titles });
  return launchPlan(plan, {
    manual: true,
    profileLabel: profile.applicant || "active profile",
    options: {
      autoScroll: options?.autoScroll !== false,
      visitJobs: options?.visitJobs !== false,
      saveJobs: options?.saveJobs !== false
    }
  });
}

async function launchPlan(plan, { slot = null, manual = false, routing = {}, options = null, profileLabel = null } = {}) {
  const pairs = Auto.planPairs(plan);
  const record = await openRecord({
    kind: "plan",
    planId: plan.id,
    planName: plan.name,
    slot,
    manual,
    pairs: pairs.map((p) => {
      const step = plan.steps[p.step];
      return {
        step: p.step + 1,
        source: step.source,
        board: SOURCES[step.source]?.name || step.source,
        title: p.title,
        profile: step.route ? "route by title" : step.profile || profileLabel || "active profile"
      };
    })
  });

  const run = {
    recordId: record.id,
    planId: plan.id,
    planName: plan.name,
    plan,
    routing,
    slot,
    manual,
    // The panel's checkboxes, for a Start with several titles; null for a
    // saved plan, which always scrolls, opens and saves.
    options,
    pairs,
    index: -1,
    harvested: false,
    stepAccepted: {},
    feedTabId: null,
    lastFeedAt: Date.now(),
    status: "running",
    startedAt: Date.now()
  };
  await setPlanRun(run);
  await markRunActive();
  pumpPlan();
  return { ok: true, recordId: record.id, pairs: pairs.length };
}

// Moves a plan on: closes a pair that is over and starts the next. Called
// whenever something that can end a pair happens — the board's harvest
// completing, either queue running dry, the watchdog's minute — and safe to
// call at any of them: a pair still working is left alone, and two calls at
// once run one after the other.
let pumping = null;
let pumpAgain = false;

function pumpPlan() {
  if (pumping) {
    pumpAgain = true;
    return pumping;
  }
  pumping = (async () => {
    try {
      do {
        pumpAgain = false;
        await pumpOnce();
      } while (pumpAgain);
    } catch (err) {
      console.warn(`[bidbot] plan: ${err?.message || err}`);
    } finally {
      pumping = null;
    }
  })();
  return pumping;
}

const queuesIdle = () => !checking && !draining && !queue.length && !checkQueue.length;

async function ownedJobsOwed(recordId, pair) {
  const { jobs = [] } = await chrome.storage.local.get("jobs");
  return jobs.some((j) => j.runId === recordId && j.pair === pair && j.href && !j.detail);
}

async function pumpOnce() {
  const run = await getPlanRun();
  if (!planOn(run)) {
    await settleAttended();
    return;
  }

  if (run.index >= 0 && run.index < run.pairs.length) {
    if (!queuesIdle()) return;
    const idle = Date.now() - run.lastFeedAt >= PAIR_IDLE_MS;
    if (!run.harvested && !idle) return;
    // With "Open each job" off nothing is ever read, so nothing is owed.
    if (run.options?.visitJobs !== false && (await ownedJobsOwed(run.recordId, run.index))) return;
    await notePair(run.index, {
      endedAt: Date.now(),
      ...(run.harvested ? {} : { note: "the board stopped reporting — ended after 10 minutes without word" })
    });
  }

  // The next pair, past any whose step has already filled its cap.
  let next = run.index + 1;
  while (next < run.pairs.length) {
    const step = run.plan.steps[run.pairs[next].step];
    if ((run.stepAccepted[run.pairs[next].step] || 0) < step.cap) break;
    await notePair(next, { skipped: `step cap of ${step.cap} new jobs reached` });
    next++;
  }

  if (next >= run.pairs.length) {
    // Its pairs are done; the plan ends once its applications are too.
    if (await applier.owes(run.recordId)) {
      if (!run.applying) {
        run.applying = true;
        run.index = run.pairs.length;
        await setPlanRun(run);
      }
      return;
    }
    await finishPlan(run, "done");
    return;
  }

  const pair = run.pairs[next];
  const step = run.plan.steps[pair.step];
  run.index = next;
  run.harvested = false;
  run.blocked = null;
  run.lastFeedAt = Date.now();
  run.feedTabId = null;
  // The filter counts against this step's cap, across its titles.
  acceptedCount = run.stepAccepted[pair.step] || 0;
  await setPlanRun(run);
  await notePair(next, { startedAt: Date.now() });
  // The panel says which search is on.
  broadcast({ type: "PLAN_PROGRESS", planName: run.planName, index: next, pairs: run.pairs.length, title: pair.title });

  const opts = run.options || {};
  try {
    const reply = await startFeed({
      source: step.source,
      // The step's own profile, for its country and market; a routed step
      // has none, and a Start with several titles writes with the active one.
      profileName: step.route ? null : step.profile || null,
      searchTitle: pair.title,
      autoScroll: opts.autoScroll ?? true,
      visitJobs: opts.visitJobs ?? true,
      saveJobs: opts.saveJobs ?? true
    });
    run.feedTabId = reply.tabId ?? null;
    await setPlanRun(run);
  } catch (err) {
    // A board that cannot be opened ends its pair, not the plan.
    await notePair(next, { failed: `could not start: ${err?.message || err}`, endedAt: Date.now() });
    run.harvested = true;
    await setPlanRun(run);
    pumpAgain = true;
  }
}

async function finishPlan(run, outcome, reason = null) {
  run.status = outcome;
  await setPlanRun(null);
  // The next run starts its own list count; the jobs listed stay.
  acceptedCount = 0;
  await closeRecord(outcome, reason);
  if (queuesIdle()) await markRunDone();
}

// What a board's status says stands between it and its results: a bot check
// or a sign-in wall (pagecheck.js), or Jobright's feed signed out with nothing
// read.
function blockedOf(status) {
  if (status?.blocked?.kind) return status.blocked;
  if (status?.harvestComplete && status.signedOut && !status.total) {
    return { kind: "signin", why: "the board is signed out" };
  }
  return null;
}

const blockedText = (b) => `${b.kind === "signin" ? "sign-in required" : "bot check"} — ${b.why}`;

// A board's FEED_STATUS: the harvest of the running pair has ended, the page
// is blocked, or at least the board is still speaking.
//
// A blocked board ends its pair as "blocked" and the plan goes on: the stream
// is stopped, nothing on the page is touched, and the tab stays open for the
// person to pass the check. Jobs it found before the wall are still worked.
async function onFeedStatus(status, sender) {
  const tabId = sender?.tab?.id;
  if (typeof tabId !== "number") return;
  const blocked = blockedOf(status);
  const run = await getPlanRun();
  if (planOn(run)) {
    if (tabId !== (feedTabId ?? run.feedTabId)) return;
    run.lastFeedAt = Date.now();
    if (blocked && !run.blocked) {
      run.blocked = blocked;
      run.harvested = true;
      await notePair(run.index, { blocked: blockedText(blocked) });
      chrome.tabs.sendMessage(tabId, { type: "STOP_STREAM" }).catch(() => {});
    }
    if (status?.harvestComplete) run.harvested = true;
    await setPlanRun(run);
    if (run.harvested) pumpPlan();
    return;
  }
  const record = await getRecord();
  if (record?.kind === "attended" && tabId === feedTabId) {
    if (blocked && !record.pairs[0].blocked) {
      record.pairs[0].blocked = blockedText(blocked);
      record.harvested = true;
    }
    if (status?.harvestComplete) record.harvested = true;
    await saveRecord();
    if (record.harvested) pumpPlan();
  }
}

// ---- a run started from the panel ------------------------------------------
//
// It gets a history entry too, with one pair. It is over once its board's
// harvest is complete and both queues are empty — or, for a feed that never
// ends its harvest (Jobright with Auto-scroll off), once nothing has happened
// for PAIR_IDLE_MS — or at Stop.

async function openAttendedRun({ source, searchTitle }) {
  // A new Start closes whatever the last one left open.
  if (await getRecord()) await closeRecord("done");
  const profile = await getProfile();
  await openRecord({
    kind: "attended",
    pairs: [{ step: null, source, board: sourceOf({ source }).name, title: searchTitle, profile: profile.applicant || "active profile" }]
  });
}

async function settleAttended() {
  const record = await getRecord();
  if (record?.kind !== "attended" || !queuesIdle()) return;
  const idle = Date.now() - (record.lastActivityAt || record.startedAt) >= PAIR_IDLE_MS;
  if (!record.harvested && !idle) return;
  if (await ownedJobsOwed(record.id, 0)) return;
  await closeRecord("done");
}

// ---------------------------------------------------------------------------
// Run history
//
// Every run — a plan's, scheduled or Run now, and one started from the panel —
// keeps an entry: when it ran, and per (step, title) what it read, kept,
// wrote, saved, held and failed, with the reasons. The open entry lives in
// storage.session with the run it describes, and moves to the history list in
// storage.local when the run ends. Counts are kept in memory and written at
// most once a second; a worker taken in between loses a second of counting,
// not the run.
// ---------------------------------------------------------------------------

let recordCache; // undefined until read; null when no run is open
let recordTimer = null;

async function getRecord() {
  if (recordCache === undefined) {
    const { runRecord = null } = await chrome.storage.session.get("runRecord");
    if (recordCache === undefined) recordCache = runRecord;
  }
  return recordCache;
}

function saveRecord() {
  if (recordTimer) return Promise.resolve();
  return new Promise((resolve) => {
    recordTimer = setTimeout(async () => {
      recordTimer = null;
      await chrome.storage.session.set({ runRecord: recordCache ?? null });
      resolve();
    }, 1000);
  });
}

async function flushRecord() {
  if (recordTimer) {
    clearTimeout(recordTimer);
    recordTimer = null;
  }
  await chrome.storage.session.set({ runRecord: recordCache ?? null });
}

const PAIR_COUNTS = Auto.RUN_COUNTS;
const MAX_REASONS = 50;

async function openRecord({ kind, planId = null, planName = null, slot = null, manual = false, pairs }) {
  recordCache = {
    id: newRunId(),
    kind,
    planId,
    planName,
    slot,
    manual,
    startedAt: Date.now(),
    endedAt: null,
    outcome: "running",
    reason: null,
    lastActivityAt: Date.now(),
    harvested: false,
    tokens: emptyTokens(),
    // Applicants whose daily resume cap was reached during the run.
    capReached: [],
    // Saved jobs by the host they apply on: { host: n }.
    applyHosts: {},
    // Each application's latest outcome: [{ id, title, company, host, outcome, reason }].
    applications: [],
    // Applicants whose daily application cap was reached during the run.
    applyCapReached: [],
    pairs: pairs.map((p) => ({
      ...p,
      ...Object.fromEntries(PAIR_COUNTS.map((k) => [k, 0])),
      tokens: emptyTokens(),
      startedAt: null,
      endedAt: null,
      skipped: null,
      blocked: null,
      note: null,
      reasons: [],
      profiles: {},
      applyHosts: {}
    }))
  };
  await flushRecord();
  return recordCache;
}

// Counts one thing against the pair a job belongs to, with its reason.
async function note(job, field, reason = null) {
  const record = await getRecord();
  if (!record || job?.runId !== record.id) return;
  const pair = record.pairs[job.pair];
  if (!pair) return;
  pair[field] = (pair[field] || 0) + 1;
  if (field === "accepted" && job.profileName) pair.profiles[job.profileName] = (pair.profiles[job.profileName] || 0) + 1;
  if (reason && pair.reasons.length < MAX_REASONS) {
    pair.reasons.push({ kind: field, title: job.title || null, company: job.company || null, reason: String(reason) });
  }
  record.lastActivityAt = Date.now();
  await saveRecord();
}

// A saved job, counted under the host it applies on: the order adapters are
// written in comes from these counts.
async function noteApplyHost(job, apply) {
  const record = await getRecord();
  if (!record || job?.runId !== record.id) return;
  const host = apply?.host || Auto.hostOf(job.href) || "unknown";
  record.applyHosts ??= {};
  record.applyHosts[host] = (record.applyHosts[host] || 0) + 1;
  const pair = record.pairs[job.pair];
  if (pair) {
    pair.applyHosts ??= {};
    pair.applyHosts[host] = (pair.applyHosts[host] || 0) + 1;
  }
  await saveRecord();
}

// An application's outcome, kept in the run's entry under its job: the
// entry lists each one, and its notification counts them.
async function noteApplication(job, outcome, reason = null) {
  const record = await getRecord();
  if (!record || !job?.runId || job.runId !== record.id) return;
  record.applications ??= [];
  const entry = {
    id: job.id,
    title: job.title || null,
    company: job.company || null,
    host: job.host || Auto.hostOf(job.href) || null,
    pair: job.pair ?? null,
    outcome,
    reason: reason ? String(reason).slice(0, 300) : null
  };
  const i = record.applications.findIndex((a) => a.id === job.id);
  if (i === -1) record.applications.push(entry);
  else record.applications[i] = entry;
  record.lastActivityAt = Date.now();
  await saveRecord();
}

async function noteApplyCap(job, cap) {
  const record = await getRecord();
  if (!record || !job?.runId || job.runId !== record.id) return;
  record.applyCapReached ??= [];
  const applicant = job.applicant || "(no applicant)";
  if (!record.applyCapReached.some((c) => c.applicant === applicant)) {
    record.applyCapReached.push({ applicant, cap, at: Date.now() });
    await saveRecord();
  }
}

// One answer's tokens, against the run and the job's pair.
async function noteTokens(job, t) {
  const record = await getRecord();
  if (!record || job?.runId !== record.id) return;
  addTokens(record.tokens, t);
  const pair = record.pairs[job.pair];
  if (pair) addTokens((pair.tokens ??= emptyTokens()), t);
  await saveRecord();
}

// A job not written because its applicant's cap was reached. The run says so
// once per applicant; the pair counts every job it held back.
async function noteCapped(job, resume) {
  const record = await getRecord();
  if (!record || job?.runId !== record.id) return;
  record.capReached ??= [];
  if (!record.capReached.some((c) => c.applicant === resume.applicant)) {
    record.capReached.push({ applicant: resume.applicant, cap: resume.cap, at: Date.now(), pair: job.pair ?? 0 });
  }
  await note(job, "capped");
}

// A card the running pair's board found.
async function noteCard() {
  const record = await getRecord();
  if (!record) return;
  const run = await getPlanRun();
  const pair = record.pairs[planOn(run) ? run.index : 0];
  if (!pair) return;
  pair.cards++;
  record.lastActivityAt = Date.now();
  await saveRecord();
}

async function notePair(index, patch) {
  const record = await getRecord();
  const pair = record?.pairs[index];
  if (!pair) return;
  for (const [k, v] of Object.entries(patch)) {
    if (k === "failed") {
      pair.failed++;
      pair.reasons.push({ kind: "failed", title: null, company: null, reason: v });
    } else {
      pair[k] = v;
    }
  }
  await flushRecord();
}

async function closeRecord(outcome, reason = null) {
  const record = await getRecord();
  if (!record) return null;
  record.outcome = outcome;
  record.reason = reason;
  record.endedAt = Date.now();
  for (const pair of record.pairs) if (pair.startedAt && !pair.endedAt) pair.endedAt = record.endedAt;
  recordCache = null;
  await flushRecord();
  await addHistory(record);
  broadcast({ type: "RUN_ENDED", record });
  return record;
}

// An entry for a run that never started — a slot skipped or missed.
async function addHistoryEntry({ planId, planName, slot, outcome, reason }) {
  await addHistory({
    id: newRunId(),
    kind: "plan",
    planId,
    planName,
    slot,
    manual: false,
    startedAt: Date.now(),
    endedAt: Date.now(),
    outcome,
    reason,
    tokens: { prompt: 0, completion: 0, total: 0 },
    pairs: []
  });
}

let historyQueue = Promise.resolve();

// Every entry is kept here (the last 60), sent on to the collector for the
// dashboard, and — for a plan's run, skip or miss — announced.
function addHistory(entry) {
  historyQueue = historyQueue.then(async () => {
    const { history = [] } = await chrome.storage.local.get("history");
    history.unshift(entry);
    await chrome.storage.local.set({ history: history.slice(0, MAX_HISTORY) });
  }, () => {});
  return historyQueue.then(async () => {
    if (entry.kind === "plan") await notifyRun(entry);
    await queueRun(entry);
  });
}

// ---------------------------------------------------------------------------
// History to the dashboard
//
// Each entry is POSTed to the collector's /api/runs. One that cannot be sent —
// the backend is down — waits in an outbox and goes with the next entry that
// can, oldest first. The outbox keeps the newest 100.
// ---------------------------------------------------------------------------

const MAX_OUTBOX = 100;
let outboxChain = Promise.resolve();

function queueRun(entry) {
  outboxChain = outboxChain.then(async () => {
    const { runOutbox = [] } = await chrome.storage.local.get("runOutbox");
    runOutbox.push(entry);
    await chrome.storage.local.set({ runOutbox: runOutbox.slice(-MAX_OUTBOX) });
    await sendOutbox();
  }).catch((err) => console.warn("[jobright] run history outbox:", err?.message || err));
  return outboxChain;
}

async function sendOutbox() {
  const { runOutbox = [] } = await chrome.storage.local.get("runOutbox");
  let sent = 0;
  for (const entry of runOutbox) {
    try {
      const { res } = await postJson(RUNS_ENDPOINT, { entry });
      if (!res.ok) break;
    } catch {
      break; // not running: the rest wait for a later run
    }
    sent++;
  }
  if (sent) {
    const { runOutbox: now = [] } = await chrome.storage.local.get("runOutbox");
    await chrome.storage.local.set({ runOutbox: now.slice(sent) });
  }
  return sent;
}

// ---------------------------------------------------------------------------
// Notifications
//
// A plan's run, skip or miss ends with one line: "Morning EU: 31 saved, 4
// held, Hipo and eJobs blocked". Clicking it opens the panel on that entry.
// ---------------------------------------------------------------------------

const NOTIFY_ICON = "icons/bidbot-128.png";
const RUN_NOTIFICATION = "run:";

async function notifyRun(entry) {
  try {
    await chrome.notifications.create(`${RUN_NOTIFICATION}${entry.id}`, {
      type: "basic",
      iconUrl: chrome.runtime.getURL(NOTIFY_ICON),
      title: "BidBot",
      message: Auto.runSummary(entry, (key) => SOURCES[key]?.name || key),
      priority: 0
    });
  } catch (err) {
    console.warn("[jobright] could not show the run notification:", err?.message || err);
  }
}

// The panel asks for this when it opens, and is told at once if it is open.
async function showRun(id) {
  await chrome.storage.session.set({ showRun: id });
  broadcast({ type: "SHOW_RUN", id });
  try {
    const win = await chrome.windows.getLastFocused();
    await chrome.sidePanel.open({ windowId: win.id });
  } catch {
    // No side panel to open from here: the panel's page in a tab instead.
    await chrome.tabs.create({ url: chrome.runtime.getURL(`sidepanel.html#run=${encodeURIComponent(id)}`) });
  }
}

// The Job bid pane, for an applying notification: a sign-in to make, a site
// the breaker switched to supervised.
async function showApplying() {
  await chrome.storage.session.set({ showPane: "bid" });
  broadcast({ type: "SHOW_PANE", pane: "bid" });
  try {
    const win = await chrome.windows.getLastFocused();
    await chrome.sidePanel.open({ windowId: win.id });
  } catch {
    await chrome.tabs.create({ url: chrome.runtime.getURL("sidepanel.html#pane=bid") });
  }
}

chrome.notifications?.onClicked.addListener((notificationId) => {
  if (notificationId.startsWith("apply-")) {
    detached("opening the applying pane", showApplying());
    chrome.notifications.clear(notificationId).catch(() => {});
    return;
  }
  if (!notificationId.startsWith(RUN_NOTIFICATION)) return;
  detached("opening the run", showRun(notificationId.slice(RUN_NOTIFICATION.length)));
  chrome.notifications.clear(notificationId).catch(() => {});
});

// ---------------------------------------------------------------------------
// Schedule
//
// One alarm, for the next slot of any enabled plan. When it fires — or when a
// worker starts, which is how a browser that was closed at slot time finds out
// — every slot due since each plan's last is decided: the latest still inside
// the grace window starts (or is skipped if a run is active), and the rest are
// recorded as missed. Each plan's marker then moves to now, so a slot is dealt
// with exactly once.
// ---------------------------------------------------------------------------

async function setScheduleMark(planId, at) {
  const { scheduleMarks = {} } = await chrome.storage.local.get("scheduleMarks");
  scheduleMarks[planId] = at;
  await chrome.storage.local.set({ scheduleMarks });
}

// The next slot of any enabled plan — shown in the panel whether or not the
// alarm for it may be set yet.
async function nextScheduledStart(now = Date.now()) {
  const automation = await getAutomation();
  if (automation.paused) return null;
  return Auto.nextStart(await getPlans(), now);
}

// Armed while paused too: a slot that comes during a pause is then recorded
// as skipped at its time, rather than taken for missed — or run late — once
// the pause is lifted.
async function armSchedule() {
  await chrome.alarms.clear(PLAN_ALARM);
  const next = Auto.nextStart(await getPlans(), Date.now());
  if (next) await chrome.alarms.create(PLAN_ALARM, { when: next.at });
  return next;
}

let checkingSchedule = null;

function checkSchedule(now = Date.now()) {
  checkingSchedule ??= decideSlots(now).finally(() => {
    checkingSchedule = null;
  });
  return checkingSchedule;
}

async function decideSlots(now) {
  const automation = await getAutomation();
  const plans = await getPlans();
  const { scheduleMarks = {} } = await chrome.storage.local.get("scheduleMarks");
  const started = [];

  for (const plan of plans) {
    if (!plan.enabled) continue;
    const last = scheduleMarks[plan.id] ?? now;
    const { run, missed } = Auto.dueSlots(plan, last, now, automation.graceMinutes);
    scheduleMarks[plan.id] = now;
    await chrome.storage.local.set({ scheduleMarks });

    for (const slot of missed) {
      await addHistoryEntry({
        planId: plan.id,
        planName: plan.name,
        slot,
        outcome: "missed",
        reason: `Chrome was closed or asleep for more than ${automation.graceMinutes} minutes after the slot`
      });
    }
    if (run === null) continue;

    if (automation.paused) {
      await addHistoryEntry({ planId: plan.id, planName: plan.name, slot: run, outcome: "skipped", reason: "automation is paused" });
      continue;
    }
    const result = await startPlan(plan.id, { slot: run });
    if (result.ok) started.push(plan.id);
    else {
      await addHistoryEntry({
        planId: plan.id,
        planName: plan.name,
        slot: run,
        outcome: "skipped",
        reason: result.busy ? "a run was active" : result.error
      });
    }
  }
  await armSchedule();
  return started;
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === PLAN_ALARM) detached("the schedule check", checkSchedule());
});

// Every worker start checks too: a slot that passed while Chrome was closed
// or the worker was down is run or recorded missed, and the alarm — which a
// browser restart may not keep — is set again.
detached("the schedule check", checkSchedule());

// ---------------------------------------------------------------------------
// Starting a board
//
// The panel's Start and each (step, title) of a plan are the same action: open
// the board on its search, start the stream, and let the filter and the visit
// queue take what it finds. One path, so a plan gets every safety an attended
// run has — the region rule, the duplicate filter, the limits, the watchdog.
// ---------------------------------------------------------------------------

async function startFeed({ profileName = null, ...options }) {
  const sourceKey = options.source || "jobright";
  const baseSource = SOURCES[sourceKey];
  // A board filed by country opens on the country this profile bids in, and
  // its adapter is told the same — and its market, which a board serving both
  // reads by when the profile names no country. The profile is the one a
  // plan step names, since every job of that step is written with it;
  // otherwise, and for a step routed by title, whose jobs each find their own
  // profile, the active one. The per-job country rule decides every card
  // regardless of which list page was opened. See "Country only".
  const profile = (profileName && (await profileForJob({ profileName }))) || (await getProfile());
  const country = String(profile.onlyCountry || "").trim();
  const region = profile.region === "EU" ? "EU" : "US";
  // Only overridden for the boards with a search url (sourceUrl returns
  // null for Jobright), so `source === SOURCES.jobright` downstream in
  // openFeedTab still holds and that tab is never force-navigated.
  const builtUrl = sourceUrl(sourceKey, options.searchTitle, country);
  const source = builtUrl ? { ...baseSource, url: builtUrl } : baseSource;
  options = { ...options, country, region };

  visitEnabled = options.visitJobs !== false;
  saveEnabled = options.saveJobs !== false;
  beginRun();
  // From here the run outlives this worker: if Chrome takes the worker
  // mid-job, the alarm wakes a new one and it picks the list back up.
  await markRunActive();

  const tabId = await openFeedTab(source);
  const reply = await tell(tabId, { type: "START_STREAM", options }, source.script);

  // Anything left over from a previous Stop resumes now. Both are started,
  // not awaited — a Start answers the panel as soon as the tab is streaming,
  // and the queues run on past it.
  tellFeed({ type: "ACCEPTED", count: feedAcceptedCount() });
  detached("the candidate filter", drainChecks());
  if (visitEnabled) detached("the visit queue", drain());

  return { ok: true, tabId, visitEnabled, saveEnabled, endpoint: SAVE_ENDPOINT, ...reply };
}

// ---------------------------------------------------------------------------
// Panel API
// ---------------------------------------------------------------------------

async function handle(msg) {
  switch (msg?.type) {
    case "GET_STATE": {
      const { jobs = [] } = await chrome.storage.local.get("jobs");
      return { ok: true, jobs };
    }

    // Opening the URL and starting the stream are one action, so the panel
    // only has to say "start".
    case "START": {
      // A plan drives the board tab and the queues itself; a Start in the
      // middle of one would take its tab from under it.
      const plan = await getPlanRun();
      if (plan?.status === "running") {
        return { ok: false, error: `the plan "${plan.planName}" is running — Stop it first` };
      }

      // Only boards with a content script can be fetched from. The panel
      // keeps Start off for the others; this is the same rule where the work
      // happens.
      const sourceKey = msg.options?.source || "jobright";
      const baseSource = SOURCES[sourceKey];
      if (!baseSource) {
        const names = Object.values(SOURCES).map((s) => s.name).join(", ");
        return { ok: false, error: `${sourceKey} is not supported yet — only ${names}` };
      }

      // A profile bids only on its own region's boards: its prompt, master
      // resume and country are written for those employers. Checked before
      // anything is opened or any run state is touched.
      const profileRegion = (await getProfile()).region;
      if (!servesRegion(baseSource, profileRegion)) {
        const serves = regionsOf(baseSource);
        return {
          ok: false,
          regionMismatch: true,
          error:
            `${baseSource.name} is a ${serves.map((r) => REGION_NAMES[r]).join(" and ")} board, but the ` +
            `active profile bids on ${REGION_NAMES[profileRegion]} jobs — load ` +
            `${serves.includes("EU") ? "an EU" : "a US"} profile, or change Region, in Settings → Profile`
        };
      }

      // "Software Engineer, Java Engineer" is two searches, run one after
      // the other as a plan of their own; one title is a run like any other.
      const titles = Auto.splitSearchTitles(msg.options?.searchTitles ?? msg.options?.searchTitle);
      if (titles.length > Auto.MAX_TITLES) {
        return { ok: false, error: `at most ${Auto.MAX_TITLES} titles at once — ${titles.length} were typed` };
      }
      if (titles.length > 1 && sourceUrl(sourceKey, "x") !== null) {
        const started = await startTitles({ source: sourceKey, titles, options: msg.options });
        return { ...started, titles };
      }

      const searchTitle = titles[0] || "";
      await openAttendedRun({ source: sourceKey, searchTitle });
      return startFeed({ ...msg.options, searchTitle, source: sourceKey });
    }

    // Everything in flight, at once: the feed tab's observer and scroll
    // harvest, the filter, the visit queue, the page load or scrape being
    // awaited, and the POST. The pending queue is kept rather than thrown
    // away, so a later Start carries on from where this left off.
    case "STOP": {
      visitEnabled = false;
      abortRun();
      // Stop means stop: the watchdog must not quietly start it again.
      await markRunDone();

      // A plan ends here: the pair running stops as an attended run would,
      // and the pairs after it are not started.
      const plan = await getPlanRun();
      if (planOn(plan)) await finishPlan(plan, "stopped", STOPPED);
      else if (await getRecord()) await closeRecord("stopped", STOPPED);

      // Every board's list tab, in case more than one is open.
      const stopped = await Promise.all(
        (await feedTabIds()).map((id) =>
          chrome.tabs.sendMessage(id, { type: "STOP_STREAM" }).then(() => true, () => false)
        )
      );
      const stoppedFeed = stopped.some(Boolean);

      queueStatus({ stopped: true });
      return { ok: true, stoppedFeed, pending: queue.length };
    }

    case "SET_VISIT":
      visitEnabled = !!msg.enabled;
      if (!visitEnabled) queue.length = 0;
      return { ok: true, visitEnabled };

    case "GET_PROFILE":
      return {
        ok: true,
        profile: await getProfile(),
        styles: listCustomStyles(await getCustomStyles()),
        profiles: profileLists(await getSavedProfiles())
      };

    case "LIST_PROFILES":
      return { ok: true, profiles: profileLists(await getSavedProfiles()) };

    // The fields only: the panel fills its form with them and leaves the
    // change for Save (or Revert) to settle.
    case "LOAD_PROFILE":
      return { ok: true, name: msg.name, fields: await loadNamedProfile(msg.name, !!msg.template) };

    case "SAVE_PROFILE_AS":
      return { ok: true, ...(await saveProfileAs(msg.name, msg.profile)) };

    case "DELETE_PROFILE":
      return { ok: true, ...(await deleteSavedProfile(msg.name)) };

    case "ADD_STYLE":
      return { ok: true, ...(await addCustomStyle(msg.name, msg.file, msg.html)) };

    case "REMOVE_STYLE":
      return { ok: true, ...(await removeCustomStyle(msg.name)) };

    case "SET_PROFILE":
      return { ok: true, profile: await setProfile(msg.patch) };

    // The four seed questions, answered or skipped: asked once per profile.
    case "SEED_APPLY":
      return { ok: true, profile: await setProfile(Applicant.seedPatch(await getProfile(), msg.answers || {})) };

    // Who a collected job would be applied as, and with what.
    case "APPLICATION_PROFILE": {
      const { jobs = [] } = await chrome.storage.local.get("jobs");
      const job = jobs.find((j) => j.key === msg.key);
      if (!job) return { ok: false, error: "no such job in the list" };
      const app = await applicationProfile(job);
      if (!app) return { ok: false, error: `the profile "${job.profileName}" this job was routed to is no longer saved` };
      const { profile, ...rest } = app;
      return { ok: true, ...rest, applicant: profile.applicant };
    }

    case "TEST_CONNECTION":
      return await testConnection(msg.apiKey, msg.model);

    case "GET_THEME":
      return { ok: true, theme: await getTheme() };

    case "SET_THEME":
      return { ok: true, theme: await setTheme(msg.theme) };

    case "SET_SAVE":
      saveEnabled = !!msg.enabled;
      return { ok: true, saveEnabled };

    case "LIST_PLANS":
      return { ok: true, plans: await getPlans() };

    case "SAVE_PLAN":
      return savePlan(msg.plan);

    case "DELETE_PLAN":
      return deletePlan(msg.id);

    // Run now: the plan from its first step, under the same one-run rule as a
    // scheduled start.
    case "RUN_PLAN":
      return startPlan(msg.id, { manual: true });

    case "GET_AUTOMATION":
      return automationState();

    case "SET_AUTOMATION":
      await setAutomation(pickAutomation(msg.patch));
      return automationState();

    case "SAVE_ROUTING":
      return saveRouting(msg.region, msg.routing);

    case "GET_HISTORY": {
      const { history = [], runOutbox = [] } = await chrome.storage.local.get(["history", "runOutbox"]);
      // The entry a clicked notification asked for, handed over once.
      const { showRun: focus = null } = await chrome.storage.session.get("showRun");
      if (focus && msg.take) await chrome.storage.session.remove("showRun");
      return { ok: true, history, current: await getRecord(), focus, unsent: runOutbox.length };
    }

    // Manual mode's Generate. Runs the generate-and-save pass on typed input
    // and answers with both outcomes; it never throws, so the panel always has
    // something to report against the job.
    case "GENERATE_MANUAL":
      return generateManual(msg.job);

    case "CLEAR": {
      // Clearing would empty the queues a plan is working through.
      const plan = await getPlanRun();
      if (planOn(plan)) return { ok: false, error: `the plan "${plan.planName}" is running — Stop it first` };
      if (await getRecord()) await closeRecord("stopped", "cleared");
      await markRunDone();
      queue.length = 0;
      queued.clear();
      checkQueue.length = 0;
      checked.clear();
      claimed.clear();
      acceptedCount = 0;
      tellFeed({ type: "ACCEPTED", count: 0 });
      visitedCount = 0;
      savedCount = 0;
      skippedCount = 0;
      notRemoteCount = 0;
      notCountryCount = 0;
      generatedCount = 0;
      await clearJobs();

      // Forget, do not re-scan. Clear empties the list and leaves it empty;
      // dropping each tab's dedupe only makes sure the next Start can find
      // those cards again rather than treating them as already seen.
      for (const id of await feedTabIds()) {
        await chrome.tabs.sendMessage(id, { type: "FORGET" }).catch(() => {});
      }
      return { ok: true };
    }

    // ---- the application queue (the Job bid pane) ----
    case "APPLY_STATE":
      return { ok: true, ...(await applier.snapshot()), today: await usageToday(), saved: await savedForApplying() };

    // Apply by hand: a saved job from the list, on the same queue.
    case "APPLY_JOB": {
      const { jobs = [] } = await chrome.storage.local.get("jobs");
      const job = jobs.find((j) => j.key === msg.key);
      if (!job) return { ok: false, error: "no such job in the list" };
      if (!job.detail?.save?.ok) return { ok: false, error: "the job has not been saved" };
      const profile = await profileForJob(job);
      return applier.enqueue(job, job.detail, { manual: true, applicant: profile?.applicant || "" });
    }

    case "APPLY_CONTINUE":
      return applier.proceed(msg.id, { answers: msg.answers || [], remember: msg.remember !== false });

    case "APPLY_APPROVE":
      return applier.approve(msg.id);

    case "APPLY_MARK":
      return applier.markApplied(msg.id);

    case "APPLY_DISMISS":
      return applier.dismiss(msg.id);

    case "APPLY_OPEN":
      return applier.openJob(msg.id);

    case "APPLY_SITE_MODE":
      return applier.setSiteMode(msg.host, msg.mode);

    default:
      return { ok: false, error: `unknown message type: ${msg?.type}` };
  }
}

// Saved jobs in the list the Job bid pane can apply to by hand.
async function savedForApplying() {
  const { jobs = [] } = await chrome.storage.local.get("jobs");
  return jobs
    .filter((j) => j.detail?.save?.ok && j.detail.save.id)
    .map((j) => ({
      key: j.key,
      title: j.title,
      company: j.company,
      href: j.href,
      recordId: j.detail.save.id,
      host: j.detail.apply?.host || Auto.hostOf(j.href),
      kind: j.detail.apply?.kind || null
    }));
}

// ---------------------------------------------------------------------------
// The application queue (applying.js), with what it needs from here.
// ---------------------------------------------------------------------------

// An answer the person typed in Needs you, kept as a stored answer on the
// profile the job was applied with.
async function storeAnswer(profileName, question, answer) {
  if (profileName) {
    const saved = await getSavedProfiles();
    if (Object.hasOwn(saved, profileName)) {
      saved[profileName] = { ...saved[profileName], storedAnswers: Applicant.addAnswer(saved[profileName].storedAnswers || "", question, answer) };
      await chrome.storage.local.set({ savedProfiles: saved });
      return;
    }
  }
  const active = await getProfile();
  await chrome.storage.local.set({ profile: { ...active, storedAnswers: Applicant.addAnswer(active.storedAnswers || "", question, answer) } });
}

async function notifyApplying(id, message) {
  try {
    await chrome.notifications.create(id, {
      type: "basic",
      iconUrl: chrome.runtime.getURL(NOTIFY_ICON),
      title: "BidBot",
      message,
      priority: 1
    });
  } catch (err) {
    console.warn("[jobright] could not show the applying notification:", err?.message || err);
  }
}

const applier = Applying.createApplier({
  apiBase: API_BASE,
  broadcast,
  holdWorker,
  notify: notifyApplying,
  applicationProfile,
  storeAnswer,
  generateAnswer,
  applyCap: async () => (await getAutomation()).applyCap,
  applicationsToday,
  countApplication,
  noteApplication,
  noteApplyCap,
  pumpPlan: () => pumpPlan(),
  log: (...a) => console.log("[jobright] apply:", ...a)
});

// What the last worker left: jobs mid-fill start again; a job whose submit
// was pressed is never pressed again.
applier.resume().catch((err) => console.warn("[jobright] apply: could not resume:", err?.message || err));

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "JOB_FOUND") {
    // A card the feed found is a candidate, not yet a caught item. The
    // collector is asked about it first; only what it does not already have
    // gets stored, shown, and queued for the real work.
    if (sender.tab) {
      detached("counting a card", noteCard());
      enqueueCheck(msg.job);
    }
    return false;
  }
  if (msg?.type === "FEED_STATUS") {
    detached("reading the feed's status", onFeedStatus(msg.status, sender));
    return false;
  }

  (async () => {
    let reply;
    try {
      reply = await handle(msg);
    } catch (err) {
      reply = { ok: false, error: err?.message || String(err) };
    }
    try {
      sendResponse(reply);
    } catch {
      // The panel can close mid-request, taking its port with it. Everything
      // is already in storage, so there is nothing to recover.
    }
  })();

  return true; // async reply
});
