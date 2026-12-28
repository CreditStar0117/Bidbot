// The side panel. Renders jobs as they stream in.
//
// The content script broadcasts every card it finds as JOB_FOUND. The service
// worker asks the collector whether it already has each one, and re-broadcasts
// only the new ones as JOB_ADDED — which is what this list renders. So a job
// the collector already holds never appears here at all.

const $ = (id) => document.getElementById(id);

const listEl = $("list");
const statusEl = $("status");
const countEl = $("count");
const emptyEl = $("empty");
const startEl = $("start");
const stopEl = $("stop");
const queueEl = $("queue");
const bidCountEl = $("bidCount");

// Keep in step with MAX_ITEMS in content.js and MAX_STORED in background.js.
const MAX_ITEMS = 50;

const rendered = new Map(); // key -> the <li>, so details can be filled in later
let sawStaleClass = false;

// Two independent things can be running, and Stop has to stay available while
// either is: the feed stream in the jobright tab, and the visit queue, which
// keeps draining after the stream itself has finished.
let feedRunning = false;
let queueRunning = false;
// A Start with several titles: each title is searched in turn, and between
// two of them neither the board nor the queue is running. Holds the search
// now on ("Java Engineer — search 2 of 4"), or "" for none.
let titlesRunning = "";

function syncButtons() {
  const active = feedRunning || queueRunning || Boolean(titlesRunning);
  // Start also waits on a job board that can actually be fetched from.
  startEl.disabled = active || !SUPPORTED_SOURCES.has(jobSource);
  stopEl.disabled = !active;
  // The board is fixed while a run is on: switching clears the list, and a
  // stream still running would fill it straight back up from the old board.
  $("jobSource").disabled = active;
  $("searchTitle").disabled = active;
}

// ---------------------------------------------------------------------------
// Job board
//
// The picker under Auto/Manual says where Auto fetches jobs from. Every board
// but Monster has a content script; Monster can be picked but has no fetcher
// yet, so Start stays off and the panel says why. The choice is remembered in
// this panel's own storage.
//
// Boards are US or EU. The worker refuses Start on a board of the other region
// than the active profile; the note under the picker says so before Start.
// ---------------------------------------------------------------------------

const SOURCE_NAMES = {
  jobright: "Jobright",
  dice: "Dice",
  glassdoor: "Glassdoor",
  builtin: "Built In",
  jobgether: "Jobgether",
  himalayas: "Himalayas",
  greenhouse: "Greenhouse",
  monster: "Monster",
  bestjobs: "BestJobs",
  devjob: "DevJob.ro",
  ejobs: "eJobs",
  hipo: "Hipo",
  remjobs: "RemJobs",
  firstengineer: "FirstEngineer",
  workremotely: "Work Remotely",
  euremotejobs: "EU Remote Jobs",
  workingnomads: "Working Nomads",
  codemind: "CodeMind Jobs",
  remotery: "Remotery"
};
const EU_SOURCES = new Set(["bestjobs", "devjob", "ejobs", "hipo", "remjobs", "firstengineer", "workremotely", "euremotejobs", "workingnomads"]);
// Boards that serve both markets. Glassdoor lists jobs in every country, so
// which ones a run sees is its search URL's business: the worker points it at
// the profile's own country for an EU profile and at Remote for a US one.
// Working Nomads, CodeMind Jobs and Remotery are read for the profile's country, or its
// market's part of the world.
const DUAL_SOURCES = new Set(["glassdoor", "workingnomads", "codemind", "remotery"]);
const SUPPORTED_SOURCES = new Set([
  "jobright", "dice", "glassdoor", "builtin", "jobgether", "himalayas", "greenhouse", "codemind", "remotery",
  ...EU_SOURCES
]);
const sourceRegion = (source) => (EU_SOURCES.has(source) ? "EU" : "US");
const sourceServes = (source, region) => DUAL_SOURCES.has(source) || sourceRegion(source) === region;
// The saved profile's region, once it has loaded. Kept here rather than read
// off savedProfile, which is declared further down than the first
// selectSource() call.
let profileRegion = null;
// What the status line says while a run opens that board's page.
const SOURCE_OPENING = {
  jobright: "Opening jobright.ai/jobs/recommend…",
  dice: "Opening the Dice job search…",
  glassdoor: "Opening the Glassdoor job search…",
  builtin: "Opening the Built In job search…",
  jobgether: "Opening the Jobgether job search…",
  himalayas: "Opening the Himalayas job search…",
  greenhouse: "Reading the Greenhouse company boards…",
  bestjobs: "Opening the BestJobs search…",
  devjob: "Opening DevJob.ro…",
  ejobs: "Opening the eJobs search…",
  hipo: "Opening the Hipo search…",
  remjobs: "Opening the RemJobs search…",
  firstengineer: "Opening the FirstEngineer search…",
  workremotely: "Opening the Work Remotely list for your country…",
  euremotejobs: "Opening the EU Remote Jobs search…",
  workingnomads: "Opening the Working Nomads list…",
  codemind: "Opening the CodeMind Jobs search…",
  remotery: "Opening the Remotery lists…"
};
const SOURCE_KEY = "jobSource";

let jobSource = "jobright";
try {
  const saved = localStorage.getItem(SOURCE_KEY);
  if (Object.hasOwn(SOURCE_NAMES, saved)) jobSource = saved;
} catch {
  // storage unavailable: Jobright, as before
}

// The boards other than Jobright search by a typed keyword; its recommend feed
// is personalized and has no search term to type. Remembered the same way the
// board choice is.
const SEARCHABLE_SOURCES = new Set(["dice", "glassdoor", "builtin", "jobgether", "himalayas", "greenhouse", "codemind", "remotery", ...EU_SOURCES]);
const SEARCH_TITLE_KEY = "searchTitle";

let searchTitle = "";
try {
  searchTitle = localStorage.getItem(SEARCH_TITLE_KEY) || "";
} catch {
  // not remembered; starts blank (falls back to "data engineer")
}

// ---------------------------------------------------------------------------
// Messaging
//
// sendMessage rejects if the worker cannot be reached or throws mid-handler.
// Unhandled, that shows up in the console as the same "Could not establish
// connection" noise as a missing content script, so it is turned into a
// rendered error instead.
// ---------------------------------------------------------------------------

async function send(msg) {
  try {
    const reply = await chrome.runtime.sendMessage(msg);
    if (reply === undefined) throw new Error("no reply from the extension service worker");
    return reply;
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

function setStatus(text, kind = "") {
  statusEl.textContent = text;
  statusEl.className = kind;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function addJob(job, { animate = true } = {}) {
  if (!job || rendered.has(job.key)) return;
  // Backstop: the feed already stops at MAX_ITEMS, but a restore from storage
  // or a stray broadcast must not grow the list past it either.
  if (rendered.size >= MAX_ITEMS) return;

  const li = document.createElement("li");
  if (animate) li.className = "fresh";
  rendered.set(job.key, li);

  // Title — a link when the card had one, plain text otherwise.
  const title = document.createElement(job.href ? "a" : "span");
  title.className = "job-title";
  title.textContent = job.title;
  if (job.href) {
    title.href = job.href;
    title.target = "_blank";
    title.rel = "noreferrer";
  }
  li.appendChild(title);

  if (job.company) {
    const company = document.createElement("span");
    company.className = "job-company";
    company.textContent = job.company;
    li.appendChild(company);
  }

  const meta = document.createElement("div");
  meta.className = "job-meta";
  meta.textContent = `#${job.index}`;
  if (!job.company) meta.textContent += " · no company found";
  if (!job.href) meta.textContent += " · no link";
  // A plan's job is written with its step's profile, or the one routing chose
  // for its title.
  if (job.profileName) {
    const how =
      job.routeRule === undefined ? "" : job.routeRule ? ` (routing rule ${job.routeRule})` : " (routing fallback)";
    meta.textContent += ` · ${job.profileName}${how}`;
  }
  li.appendChild(meta);

  listEl.appendChild(li);

  // A job restored from storage may already carry its reading.
  if (job.detail) addDetail(job.key, job.detail);

  if (job.staleTitleClass || job.staleCompanyClass) sawStaleClass = true;
  updateCount();
}

// ---------------------------------------------------------------------------
// The detail reading, filled in once the worker has opened and read the job's
// own page.
// ---------------------------------------------------------------------------

function addDetail(key, detail) {
  const li = rendered.get(key);
  if (!li || li.dataset.detailed) return;
  li.dataset.detailed = "1";

  if (!detail?.ok) {
    li.classList.add("failed");
    li.appendChild(tag("job-note warn", `Could not read: ${detail?.error || "unknown"}`));
    return;
  }

  // The whole point of the pass: a LinkedIn origin ends it here.
  if (detail.isLinkedIn) {
    li.classList.add("dropped");
    li.appendChild(tag("job-note", "LinkedIn posting · tab closed, skipped"));
    return;
  }

  // Still in the queue when the collector got the company some other way.
  if (detail.duplicate) {
    li.classList.add("dropped");
    li.appendChild(tag("job-note", "Already applied · not opened, skipped"));
    return;
  }

  // Remote only: the posting said hybrid or on-site, so nothing was written
  // or sent for it. Says what gave it away, so a wrong call can be spotted.
  if (detail.notRemote) {
    li.classList.add("dropped");
    li.appendChild(tag("job-note", notRemoteNote(detail.notRemote)));
    return;
  }

  // Country only: remote, but remote inside somewhere else. Says the place it
  // read and where it read it, so a wrong call can be spotted the same way.
  if (detail.notCountry) {
    li.classList.add("dropped");
    li.appendChild(tag("job-note", notCountryNote(detail.notCountry)));
    return;
  }

  // The POST outcome is the thing you actually need to see at a glance, so it
  // sits on the row rather than inside the collapsed block.
  // Generation runs before the save, so its outcome is reported first.
  if (detail.resume && !detail.resume.ok) {
    li.appendChild(
      tag(
        detail.resume.skipped ? "job-note" : "job-note warn",
        `No resume: ${detail.resume.error}`
      )
    );
    // The save is gated on the resume, so this job went nowhere. Say so plainly
    // rather than leaving a row with no outcome on it at all.
    li.classList.add("failed");
    li.appendChild(tag("job-note warn", "Not sent — nothing is saved without a resume"));
  }

  // A resume that built but not cleanly — wrong number of roles, an empty job.
  for (const w of detail.resume?.warnings || []) {
    li.appendChild(tag("job-note warn", w));
  }
  appendQualityNotes(li, detail.resume);

  if (detail.save) {
    li.appendChild(
      detail.save.ok
        ? detail.resume?.hold?.length
          ? tag("job-note warn", "Saved, held for your review — it stays pending until approved")
          : tag("job-note saved", detail.resume?.ok ? "Saved with resume" : "Saved to localhost:4500")
        : detail.save.duplicate
          ? tag("job-note", "Already applied · not saved again")
          : tag("job-note warn", `Save failed: ${detail.save.error}`)
    );

    // Saved, but the duplicate check itself was not answered.
    if (detail.save.checkError) {
      li.appendChild(tag("job-note warn", `Duplicate check failed: ${detail.save.checkError}`));
    }
  }

  if (!detail.descriptionFound) {
    li.appendChild(tag("job-note warn", "No #overview-1 element on the page"));
  }

  const box = document.createElement("details");
  box.className = "detail";

  const summary = document.createElement("summary");
  summary.textContent = detail.resume?.raw
    ? `Answer · ${detail.resume.raw.length.toLocaleString()} chars`
    : detail.descriptionFound
      ? "Read, but no answer"
      : "No description found";
  box.appendChild(summary);

  if (detail.originText || detail.originHref) {
    box.appendChild(field("Source", detail.originText || detail.originHref));
  }

  // Confirms the trim actually bit, rather than leaving you to eyeball the HTML.
  // The EU boards' reader does no trimming, so it reports no counts.
  if (detail.descriptionFound && typeof detail.droppedSections === "number") {
    box.appendChild(
      field(
        "Trimmed",
        `${detail.droppedSections} leading section(s), ${detail.droppedBlocks} block(s) removed`
      )
    );
  }

  if (detail.resume?.ok) {
    const r = detail.resume;
    box.appendChild(
      field(
        "Resume built",
        `${r.html.length.toLocaleString()} chars of HTML · ` +
          `${r.data.SKILLS.length} skills line(s) · ` +
          `${r.data.EXPERIENCE.reduce((n, e) => n + (e.bullets ?? e).length, 0)} bullet(s) across ` +
          `${r.data.EXPERIENCE.length} role(s)`
      )
    );
    box.appendChild(field("Summary", r.data.SUMMARY));
    if (r.coverletter) box.appendChild(field("Cover letter", r.coverletter));
  }

  // What the model actually returned, parsed or not. The job description is
  // deliberately not shown — it is readable on the job's own page, and this
  // block is for checking the answer against the prompt.
  if (detail.resume?.raw) {
    box.appendChild(
      field(detail.resume.ok ? "Answer" : "Answer (did not parse)", detail.resume.raw)
    );
  }

  if (detail.staleDetailClass) sawStaleClass = true;

  li.appendChild(box);
}

// "Not remote · hybrid per the description — “3 days a week in the office” ·
// skipped". The quote is left off when it only repeats the kind.
const WORKPLACE_NAMES = { hybrid: "hybrid", onsite: "on-site" };
const WORKPLACE_SOURCES = {
  label: "the posting's work type",
  title: "the title",
  location: "the location",
  description: "the description"
};

function notRemoteNote({ workplace, via, text } = {}) {
  const kind = WORKPLACE_NAMES[workplace] || "not remote";
  const said = String(text || "").replace(/\s+/g, " ").trim();
  const plain = said.toLowerCase().replace(/[^a-z]/g, "");
  const quote =
    said && plain !== kind.replace(/[^a-z]/g, "") ? ` — “${said.length > 80 ? `${said.slice(0, 79)}…` : said}”` : "";
  const where = WORKPLACE_SOURCES[via] ? ` per ${WORKPLACE_SOURCES[via]}` : "";
  return `Not remote · ${kind}${where}${quote} · skipped`;
}

// "Not Romania · Germany per the location — “Berlin, Germany” · skipped".
// The place is named rather than the country it stands for, so a city read as
// the wrong country is visible at a glance.
const COUNTRY_SOURCES = {
  location: "the location",
  title: "the title",
  description: "the description"
};

function notCountryNote({ country, place, via, text, strict } = {}) {
  const said = String(text || "").replace(/\s+/g, " ").trim();
  const named = String(place || "").trim();
  const quote =
    said && said.toLowerCase() !== named.toLowerCase()
      ? ` — “${said.length > 80 ? `${said.slice(0, 79)}…` : said}”`
      : "";
  const where = COUNTRY_SOURCES[via] ? ` per ${COUNTRY_SOURCES[via]}` : "";
  const shown = named ? named.replace(/\b[a-z]/g, (c) => c.toUpperCase()) : "another country";
  // Strict is the setting that drops a worldwide job, so the row says so:
  // otherwise "Not Romania · Worldwide" reads like a mistake.
  const why = strict && named && !/^[A-Z]/.test(named) ? `, only ${country || "the country"} or Europe-wide` : "";
  return `Not ${country || "your country"} · ${shown}${where}${quote}${why} · skipped`;
}

function tag(className, text) {
  const el = document.createElement("div");
  el.className = className;
  el.textContent = text;
  return el;
}

function field(label, text) {
  const wrap = document.createElement("div");
  wrap.className = "field";
  wrap.appendChild(tag("field-label", label));
  wrap.appendChild(tag("field-text", text));
  return wrap;
}

function updateCount() {
  countEl.textContent = String(rendered.size);
  emptyEl.hidden = rendered.size > 0;
  bidCountEl.textContent = String(rendered.size);
}

function setRunning(next) {
  feedRunning = next;
  syncButtons();
}

// ---------------------------------------------------------------------------
// Live stream
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg) => {
  // JOB_ADDED, not JOB_FOUND: the worker asks the collector about every card
  // the feed finds, and only broadcasts the ones it does not already have. So
  // the list holds exactly the jobs that are new to the collector.
  if (msg?.type === "JOB_ADDED") {
    addJob(msg.job);
    return false;
  }

  if (msg?.type === "JOB_DETAIL") {
    addDetail(msg.key, msg.detail);
    return false;
  }

  if (msg?.type === "DETAIL_STATUS") {
    const s = msg.status;
    queueRunning = s.draining;
    syncButtons();
    queueEl.hidden = !s.draining && !s.pending && !s.collectorDown;
    queueEl.classList.toggle("warn", Boolean(s.collectorDown));
    const tally =
      `${s.visited} read · ${s.generated} written · ${s.saved} saved · ${s.skipped} filtered out` +
      ` · ${s.notRemote || 0} not remote · ${s.notCountry || 0} elsewhere`;
    // New cards wait for the collector rather than going through unchecked,
    // so this says why the list has stopped growing.
    queueEl.textContent = s.collectorDown
      ? `Duplicate check waiting for the backend (${s.collectorDown}) — start it and the run carries on · ${tally}`
      : s.draining
        ? `Reading · ${s.pending} queued · ${tally}${s.current ? ` · ${s.current}` : ""}`
        : tally;
    return false;
  }

  // The worker moved a manual pass on to its next stage. Only the panel that
  // asked for it has anything on screen to update, and it is the only one
  // listening.
  if (msg?.type === "MANUAL_STATUS") {
    if (msg.stage === "generating") showManualStatus("Writing the resume — this takes as long as the model does…");
    if (msg.stage === "saving") showManualStatus("Resume built — sending it to localhost:4500…");
    return false;
  }

  // A Start with several titles (or a plan) moved on to its next search, or
  // ended. Followed even when this panel was opened mid-run.
  if (msg?.type === "PLAN_PROGRESS") {
    titlesRunning = `${msg.title || "search"} — search ${msg.index + 1} of ${msg.pairs}`;
    setStatus(`${titlesRunning} · opening the board…`, "live");
    syncButtons();
    return false;
  }
  if (msg?.type === "RUN_ENDED" && titlesRunning && msg.record?.kind === "plan") {
    titlesRunning = "";
    syncButtons();
    const outcome = msg.record?.outcome === "stopped" ? "Stopped" : "Done";
    setStatus(`${outcome} · every title searched`);
    return false;
  }

  if (msg?.type === "FEED_STATUS") {
    const s = msg.status;
    setRunning(s.streaming);
    // Which of several titles these counts are for.
    const on = titlesRunning ? `${titlesRunning} · ` : "";

    if (s.signedOut) {
      setStatus("No cards — you are probably signed out of jobright.ai.", "err");
    } else if (s.streaming && !s.onRecommendPage) {
      setStatus("That tab left the job list.", "err");
    } else if (s.atLimit) {
      setStatus(`${on}${s.accepted} new · limit reached, no more scrolling`);
    } else if (s.harvesting) {
      setStatus(`${on}Scrolling the list… ${s.accepted} new of ${s.limit}`, "live");
    } else if (s.streaming) {
      const tail = sawStaleClass ? " · class hash changed, prefix match held" : "";
      setStatus(`${on}Watching for new cards · ${s.accepted} new of ${s.total} seen${tail}`, "live");
    } else if (titlesRunning) {
      setStatus(`${on}${s.accepted} new of ${s.total} seen · writing their resumes before the next title`, "live");
    } else {
      setStatus(`Stopped · ${s.accepted} new of ${s.total} seen`);
    }
    return false;
  }

  return false;
});

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

startEl.addEventListener("click", async () => {
  if (feedRunning || queueRunning) return;

  setStatus(SOURCE_OPENING[jobSource] || "Opening the job board…", "live");
  setRunning(true);

  const reply = await send({
    type: "START",
    options: {
      source: jobSource,
      searchTitle,
      autoScroll: $("autoScroll").checked,
      visitJobs: $("visitJobs").checked,
      saveJobs: $("saveJobs").checked
    }
  });

  if (!reply.ok) {
    setRunning(false);
    setStatus(`Error: ${reply.error}`, "err");
    return;
  }
  // Several titles: searched one after the other, each its own list.
  if (reply.titles?.length > 1) {
    titlesRunning = `${reply.titles[0]} — search 1 of ${reply.titles.length}`;
    setStatus(`${titlesRunning} · opening the board…`, "live");
    syncButtons();
  }
});

// Stops everything in flight, not just the next thing: the feed observer and
// its scroll, the visit queue, whatever page load or scrape is being awaited,
// and the POST. The UI flips immediately rather than waiting for the round
// trip, so the button never feels ignored.
stopEl.addEventListener("click", async () => {
  feedRunning = false;
  queueRunning = false;
  titlesRunning = "";
  syncButtons();
  setStatus("Stopping…");

  const reply = await send({ type: "STOP" });

  setStatus(
    reply.ok
      ? `Stopped${reply.pending ? ` · ${reply.pending} left in the queue` : ""}`
      : `Stopped with errors: ${reply.error}`,
    reply.ok ? "" : "err"
  );
});

// Toggling mid-run takes effect immediately rather than waiting for a restart.
$("visitJobs").addEventListener("change", (e) =>
  send({ type: "SET_VISIT", enabled: e.target.checked })
);

$("saveJobs").addEventListener("change", (e) =>
  send({ type: "SET_SAVE", enabled: e.target.checked })
);

// Empties the list here and in the worker. Clear does it on demand; changing
// the job board does it too, so one board's jobs never sit under another's.
async function clearList() {
  listEl.replaceChildren();
  rendered.clear();
  sawStaleClass = false;
  queueEl.hidden = true;
  updateCount();
  await send({ type: "CLEAR" });
}

$("clear").addEventListener("click", clearList);

// ---------------------------------------------------------------------------
// Auto / Manual
//
// One switch over one pipeline. Auto is what the panel has always done: watch
// the jobright feed and let the queue open, read, write and send each card.
// Manual hands the worker the two things that pass would have read off the
// page — the company and the description — typed in here, and runs the rest
// of it unchanged, so the resume is written and POSTed the same way and the
// collector turns it into the same PDFs.
//
// Switching only shows and hides, like the tab strips below: a run started in
// Auto keeps streaming into the list behind the form, and a half-typed
// description survives a look at the feed.
// ---------------------------------------------------------------------------

const modeSwitchEl = $("modeSwitch");
const autoControlsEl = $("auto-controls");
const manualLeadEl = $("manual-lead");
const modeButtons = [...modeSwitchEl.querySelectorAll('[role="radio"]')];

function selectMode(button) {
  for (const b of modeButtons) {
    const on = b === button;
    b.setAttribute("aria-checked", String(on));
    b.tabIndex = on ? 0 : -1; // one stop in the tab order, arrows move within
    $(b.getAttribute("aria-controls")).hidden = !on;
  }
  // The feed's own controls belong to Auto: Start/Stop and the three options
  // have nothing to act on when the job is being typed in.
  const manual = button.id === "mode-manual";
  autoControlsEl.hidden = manual;
  manualLeadEl.hidden = !manual;
}

for (const button of modeButtons) {
  button.addEventListener("click", () => selectMode(button));

  button.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = modeButtons[(modeButtons.indexOf(button) + step + modeButtons.length) % modeButtons.length];
    selectMode(next);
    next.focus();
  });
}

const jobSourceEl = $("jobSource");
const sourceNoteEl = $("sourceNote");
const searchTitleEl = $("searchTitle");

// Says why Start will not work on this board, before it is pressed: the board
// has no fetcher yet, or it is of the other region than the saved profile.
// Run again whenever either side changes.
function syncSourceNote() {
  let note = "";
  const region = sourceRegion(jobSource);
  if (!SUPPORTED_SOURCES.has(jobSource)) {
    note = `${SOURCE_NAMES[jobSource]} is not connected yet — every other board fetches jobs.`;
  } else if (profileRegion && !sourceServes(jobSource, profileRegion)) {
    note = region === "EU"
      ? `${SOURCE_NAMES[jobSource]} is a European board, but the active profile bids on US jobs — ` +
        "load an EU profile under Settings → Profile, then Save."
      : `${SOURCE_NAMES[jobSource]} is a US board, but the active profile bids on European jobs — ` +
        "load a US profile under Settings → Profile, then Save.";
  }
  sourceNoteEl.hidden = !note;
  sourceNoteEl.textContent = note;
}

function noteProfileRegion(profile) {
  profileRegion = profile?.region === "EU" ? "EU" : "US";
  syncSourceNote();
}

function selectSource(source) {
  jobSource = source;
  jobSourceEl.value = source;
  syncSourceNote();
  searchTitleEl.hidden = !SEARCHABLE_SOURCES.has(source);
  try {
    localStorage.setItem(SOURCE_KEY, source);
  } catch {
    // not remembered; the choice still applies until the panel closes
  }
  syncButtons();
}

// A different board starts from an empty list.
jobSourceEl.addEventListener("change", () => {
  if (jobSourceEl.value === jobSource) return;
  selectSource(jobSourceEl.value);
  clearList();
});

searchTitleEl.value = searchTitle;
searchTitleEl.addEventListener("change", () => {
  searchTitle = searchTitleEl.value.trim();
  try {
    localStorage.setItem(SEARCH_TITLE_KEY, searchTitle);
  } catch {
    // not remembered; the typed title still applies until the panel closes
  }
});

selectSource(jobSource);

const manualGenerateEl = $("manualGenerate");
const manualStatusEl = $("manualStatus");
const manualResultEl = $("manualResult");

function showManualStatus(text, kind = "") {
  manualStatusEl.hidden = !text;
  manualStatusEl.className = `hint ${kind}`.trim();
  manualStatusEl.textContent = text;
}

// The same outcomes the feed puts on a row, under the form instead: what the
// model gave back, whether it was sent, and the answer itself to check the
// first two against.
function renderManualResult({ resume, save, duplicate, checkError }) {
  manualResultEl.replaceChildren();

  // Nothing was sent, whether this was found before the model was asked or by
  // the collector at the save.
  if (duplicate) {
    showManualStatus("Already applied — this applicant has a record at this company. Nothing saved.", "warn");
    return;
  }

  // The check failing is not a reason to hold the job back, but it means the
  // job went ahead without knowing whether it was a repeat.
  if (checkError) {
    manualResultEl.appendChild(tag("job-note warn", `Duplicate check failed: ${checkError}`));
  }

  if (!resume?.ok) {
    showManualStatus(`No resume: ${resume?.error || "unknown"}`, "warn");
    // Gated exactly as a feed job is — a resume that did not build means
    // nothing was sent, so the collector has nothing half-written in it.
    manualResultEl.appendChild(tag("job-note warn", "Not sent — nothing is saved without a resume"));
    if (resume?.raw) {
      manualResultEl.appendChild(field("Answer (did not parse)", resume.raw));
    }
    return;
  }

  for (const w of resume.warnings || []) {
    manualResultEl.appendChild(tag("job-note warn", w));
  }
  appendQualityNotes(manualResultEl, resume);

  showManualStatus(
    save?.ok
      ? "Saved with resume — the collector writes the PDFs from here."
      : `Save failed: ${save?.error || "unknown"}`,
    save?.ok ? "saved" : "warn"
  );

  const box = document.createElement("details");
  box.className = "detail";

  const summary = document.createElement("summary");
  summary.textContent = `Answer · ${resume.raw.length.toLocaleString()} chars`;
  box.appendChild(summary);

  box.appendChild(
    field(
      "Resume built",
      `${resume.html.length.toLocaleString()} chars of HTML · ` +
        `${resume.data.SKILLS.length} skills line(s) · ` +
        `${resume.data.EXPERIENCE.reduce((n, e) => n + (e.bullets ?? e).length, 0)} bullet(s) across ` +
        `${resume.data.EXPERIENCE.length} role(s)`
    )
  );
  box.appendChild(field("Summary", resume.data.SUMMARY));
  if (resume.coverletter) box.appendChild(field("Cover letter", resume.coverletter));
  box.appendChild(field("Answer", resume.raw));

  manualResultEl.appendChild(box);
}

manualGenerateEl.addEventListener("click", async () => {
  const company = $("manualCompany").value.trim();
  const title = $("manualTitle").value.trim();
  const url = $("manualUrl").value.trim();
  const description = $("manualDescription").value.trim();

  manualResultEl.replaceChildren();

  // /save-data rejects a job with no title, so it is asked for here rather
  // than letting the model spend a call on something that cannot be filed.
  if (!company || !title || !description) {
    showManualStatus("Company, job title and job description are all needed.", "warn");
    return;
  }

  manualGenerateEl.disabled = true;
  showManualStatus("Checking whether the collector already has this job…");

  const reply = await send({ type: "GENERATE_MANUAL", job: { company, title, url, description } });

  manualGenerateEl.disabled = false;

  if (!reply.ok) {
    showManualStatus(`Failed: ${reply.error}`, "warn");
    return;
  }

  renderManualResult(reply);
});

// ---------------------------------------------------------------------------
// Profile
//
// Saved on change, which for a text field and a textarea means on blur — so a
// prompt is not written on every keystroke.
// ---------------------------------------------------------------------------

// Everything the ChatGPT setting screen holds. `model`, `resumeStyle` and
// `region` are handled separately because they are selects — model with a
// free-text escape hatch, resumeStyle with the built-in list plus any added
// with Style add, region with US and EU only; the rest are plain inputs and
// textareas, read and written the same way.
const QUALITY_FIELDS = ["qualityRoles", "qualityBullets", "qualitySkillLines", "qualityMinWords", "qualityBanned", "qualityHeadline"];
// The Applying tab: the applicant's details and stored answers, all read and
// written by value like the text fields (the two selects included), and the
// preferences, which are checkboxes.
const APPLY_TEXT_FIELDS = [
  "apFirstName", "apMiddleName", "apLastName", "apEmail", "apPhoneCode", "apPhone",
  "apStreet", "apCity", "apPostcode", "apState", "apCountry",
  "apLinkedIn", "apGitHub", "apPortfolio", "apWorkAuth", "apSponsorship",
  "apNoticePeriod", "apEarliestStart", "apSalary", "apSalaryCurrency",
  "apRelocation", "apWorkMode", "apLanguages",
  "apGender", "apEthnicity", "apVeteran", "apDisability", "storedAnswers"
];
const PROFILE_CHECK_FIELDS = ["generatedAnswers", "attestation", "consentMarketing", "consentTalentPool", "strictCountry"];
const CHECK_DEFAULTS = { generatedAnswers: true, attestation: false, consentMarketing: false, consentTalentPool: false, strictCountry: false };
const PROFILE_TEXT_FIELDS = [
  "apiKey", "prompt", "masterResume", "fixedSummary", "countryName", "onlyCountry", "applicant", ...QUALITY_FIELDS, ...APPLY_TEXT_FIELDS
];
const PROFILE_FIELDS = [...PROFILE_TEXT_FIELDS, ...PROFILE_CHECK_FIELDS, "model", "resumeStyle", "region"];
// Kept with the profile but not shown in the form: a Load sets them and a
// Save sends them back unchanged. Site modes are set in the Job bid pane.
const CARRIED_DEFAULTS = { template: "", applySeeded: false };
const CARRIED_FIELDS = Object.keys(CARRIED_DEFAULTS);
let carried = {};

const CUSTOM_MODEL = "__custom__";
const DEFAULT_RESUME_STYLE = "DE-1";
const modelEl = $("model");
const resumeStyleEl = $("resumeStyle");
const regionEl = $("region");
const modelCustomEl = $("modelCustom");
const saveProfileEl = $("saveProfile");
const revertProfileEl = $("revertProfile");
const profileStatusEl = $("profileStatus");

// The last saved values, so "has anything changed?" is a comparison rather
// than a flag that can drift out of step with the fields.
let savedProfile = null;

// A model the list does not carry — a pinned snapshot, or one released after
// this build — selects Custom… and shows the free-text box.
function setModelControls(model) {
  const known = [...modelEl.options].some((o) => o.value === model);
  modelEl.value = known ? model : CUSTOM_MODEL;
  modelCustomEl.value = known ? "" : model;
  modelCustomEl.hidden = known;
}

// Only the key is trimmed — a prompt or an address may legitimately carry
// leading whitespace, and silently rewriting what was typed is worse than
// storing it as-is.
function readForm() {
  const out = {
    model: modelEl.value === CUSTOM_MODEL ? modelCustomEl.value.trim() : modelEl.value,
    resumeStyle: resumeStyleEl.value,
    region: regionEl.value
  };
  for (const f of PROFILE_TEXT_FIELDS) out[f] = $(f).value;
  for (const f of PROFILE_CHECK_FIELDS) out[f] = $(f).checked;
  out.apiKey = out.apiKey.trim();
  return { ...carried, ...out };
}

// What the quality gate said about a resume: the short bullets lengthened
// before it was checked again, then held with its reasons, written twice to
// fix them, or — in a run you started — the rules it broke.
function appendQualityNotes(parent, resume) {
  if (!resume?.ok) return;
  const done = resume.lengthened?.length || 0;
  const left = resume.notLengthened || [];
  const why = left.map((k) => `${k.name} (${k.why})`).join("; ");
  if (done) {
    const s = done === 1 ? "" : "s";
    parent.appendChild(tag("job-note", `Lengthened ${done} short bullet${s}${left.length ? ` · ${left.length} kept as written: ${why}` : ""}`));
  } else if (left.length) {
    parent.appendChild(tag("job-note warn", `Not lengthened: ${why}`));
  }
  if (resume.hold?.length) {
    parent.appendChild(tag("job-note warn", `Held for review: ${resume.hold.join("; ")}`));
  } else if (resume.regenerated?.length) {
    parent.appendChild(tag("job-note", `Written twice — the first answer broke: ${resume.regenerated.join("; ")}`));
  } else {
    for (const g of resume.gate || []) parent.appendChild(tag("job-note warn", `Quality: ${g}`));
  }
}

function fillForm(profile) {
  carried = Object.fromEntries(CARRIED_FIELDS.map((f) => [f, profile[f] ?? CARRIED_DEFAULTS[f]]));
  for (const f of PROFILE_TEXT_FIELDS) $(f).value = profile[f] ?? "";
  for (const f of PROFILE_CHECK_FIELDS) $(f).checked = profile[f] ?? CHECK_DEFAULTS[f];
  syncSeedCard();
  setModelControls(profile.model ?? "");
  // A profile stored before regions existed bids on US boards, as the worker
  // reads it too.
  regionEl.value = profile.region === "EU" ? "EU" : "US";
  // A style this build does not carry — one stored by a later build, or one
  // since removed — would otherwise leave the select blank. Showing the
  // default instead matches what the worker will actually fall back to, and
  // the row reads as an unsaved change until it is saved.
  const style = profile.resumeStyle ?? DEFAULT_RESUME_STYLE;
  const knownStyle = [...resumeStyleEl.options].some((o) => o.value === style);
  resumeStyleEl.value = knownStyle ? style : DEFAULT_RESUME_STYLE;
  syncRemoveStyle();
}

const isDirty = () => {
  if (!savedProfile) return false;
  const now = readForm();
  return PROFILE_FIELDS.some((f) =>
    PROFILE_CHECK_FIELDS.includes(f)
      ? now[f] !== (savedProfile[f] ?? CHECK_DEFAULTS[f])
      : now[f] !== (savedProfile[f] ?? "")
  );
};

// Save is only offered when there is something to save, and an unsaved edit
// says so — without the old save-on-blur, a change left sitting in a field
// would otherwise look identical to a saved one.
function syncProfileButtons() {
  const dirty = isDirty();
  saveProfileEl.disabled = !dirty;
  revertProfileEl.disabled = !dirty;

  if (dirty) {
    profileStatusEl.className = "hint dirty";
    profileStatusEl.textContent = "Unsaved changes.";
  } else {
    showKeyState(savedProfile?.apiKey);
  }
}

function showKeyState(apiKey) {
  profileStatusEl.className = "hint";
  profileStatusEl.textContent = apiKey
    ? "Key set. Resumes are generated for companies this applicant has not applied to yet."
    : "No key set — nothing will be saved, since a job is only sent once its resume is built.";
}

async function loadProfile() {
  const reply = await send({ type: "GET_PROFILE" });
  if (!reply.ok) {
    profileStatusEl.className = "hint warn";
    profileStatusEl.textContent = `Could not load: ${reply.error}`;
    return;
  }
  // Options first: fillForm treats a style the select does not carry as
  // unknown and falls back to the default.
  renderCustomStyles(reply.styles);
  savedProfile = reply.profile;
  fillForm(savedProfile);
  syncProfileButtons();
  renderProfileList(reply.profiles);
  noteProfileRegion(savedProfile);
}

// ---------------------------------------------------------------------------
// The seed questions
//
// Asked once per profile, at the top of the Applying tab, so the first forms
// are not all Needs you. Save answers and Skip both settle it: the answers go
// to the details and stored answers below, and the card does not come back.
// Unsaved edits elsewhere in the form are kept.
// ---------------------------------------------------------------------------

const seedCardEl = $("seedCard");
const SEEDED_FIELDS = ["apRelocation", "apWorkMode", "apEarliestStart", "storedAnswers", "applySeeded"];

function syncSeedCard() {
  seedCardEl.hidden = !savedProfile || !!savedProfile.applySeeded;
}

async function settleSeed(answers) {
  const status = $("seedStatus");
  const reply = await send({ type: "SEED_APPLY", answers });
  if (!reply.ok) {
    status.hidden = false;
    status.className = "hint warn";
    status.textContent = `Could not save: ${reply.error}`;
    return;
  }
  const edits = readForm();
  savedProfile = reply.profile;
  fillForm({ ...edits, ...Object.fromEntries(SEEDED_FIELDS.map((f) => [f, savedProfile[f]])) });
  syncProfileButtons();
}

$("seedSave").addEventListener("click", () =>
  settleSeed({
    heard: $("seedHeard").value,
    relocation: $("seedRelocation").value,
    workMode: $("seedWorkMode").value,
    earliestStart: $("seedStart").value
  })
);
$("seedSkip").addEventListener("click", () => settleSeed({}));

// ---------------------------------------------------------------------------
// Test connection
//
// Uses whatever is currently typed in API key and Model, not the saved
// profile — the point is to check a key or model before committing to Save,
// the same as trying it out. The worker sends one fixed prompt to OpenAI and
// hands back the reply verbatim, so what is shown is exactly what came back,
// not this panel's interpretation of it.
// ---------------------------------------------------------------------------

const testConnectionEl = $("testConnection");
const testStatusEl = $("testStatus");

function showTestStatus(text, kind = "") {
  testStatusEl.hidden = !text;
  testStatusEl.className = `hint ${kind}`.trim();
  testStatusEl.textContent = text;
}

testConnectionEl.addEventListener("click", async () => {
  const apiKey = $("apiKey").value.trim();
  const model = modelEl.value === CUSTOM_MODEL ? modelCustomEl.value.trim() : modelEl.value;

  if (!apiKey) {
    showTestStatus("Enter an API key first.", "warn");
    return;
  }
  if (!model) {
    showTestStatus("Enter a model id, or pick one from the list.", "warn");
    return;
  }

  testConnectionEl.disabled = true;
  showTestStatus("Testing…");

  const reply = await send({ type: "TEST_CONNECTION", apiKey, model });

  testConnectionEl.disabled = false;

  if (!reply.ok) {
    showTestStatus(`Failed: ${reply.error}`, "warn");
    return;
  }

  showTestStatus(`Received: "${reply.reply}"`, "saved");
});

// ---------------------------------------------------------------------------
// Style add
//
// The picked HTML file is read here and handed to the worker, which checks it
// has the holes the builder fills and keeps it in storage — an extension
// cannot write into its own folder. It then appears in Resume style and is
// used for every resume built while it is selected and saved.
// ---------------------------------------------------------------------------

const addStyleEl = $("addStyle");
const removeStyleEl = $("removeStyle");
const styleFileEl = $("styleFile");
const styleStatusEl = $("styleStatus");
const BUILTIN_STYLES = new Set([...resumeStyleEl.options].map((o) => o.value));

function renderCustomStyles(styles = []) {
  for (const o of [...resumeStyleEl.options]) {
    if (!BUILTIN_STYLES.has(o.value)) o.remove();
  }
  for (const s of styles) {
    resumeStyleEl.add(new Option(`${s.name} — added from ${s.file || "file"}`, s.name));
  }
  syncRemoveStyle();
}

function syncRemoveStyle() {
  removeStyleEl.disabled = BUILTIN_STYLES.has(resumeStyleEl.value);
}

function showStyleStatus(text, kind = "") {
  styleStatusEl.hidden = !text;
  styleStatusEl.className = `hint ${kind}`.trim();
  styleStatusEl.textContent = text;
}

addStyleEl.addEventListener("click", () => {
  styleFileEl.value = ""; // so picking the same file again still fires change
  styleFileEl.click();
});

styleFileEl.addEventListener("change", async () => {
  const file = styleFileEl.files?.[0];
  if (!file) return;

  const name = file.name.replace(/\.html?$/i, "");
  addStyleEl.disabled = true;
  try {
    const reply = await send({ type: "ADD_STYLE", name, file: file.name, html: await file.text() });
    if (!reply.ok) {
      showStyleStatus(`Could not add ${file.name}: ${reply.error}`, "warn");
      return;
    }
    renderCustomStyles(reply.styles);
    resumeStyleEl.value = reply.name;
    syncRemoveStyle();
    syncProfileButtons();
    showStyleStatus(
      `${reply.replaced ? "Replaced" : "Added"} "${reply.name}".` +
        (isDirty() ? " Press Save to build resumes with it." : ""),
      "saved"
    );
  } catch (err) {
    showStyleStatus(`Could not read ${file.name}: ${err?.message || err}`, "warn");
  } finally {
    addStyleEl.disabled = false;
  }
});

removeStyleEl.addEventListener("click", async () => {
  const name = resumeStyleEl.value;
  if (BUILTIN_STYLES.has(name)) return;

  const reply = await send({ type: "REMOVE_STYLE", name });
  if (!reply.ok) {
    showStyleStatus(`Could not remove: ${reply.error}`, "warn");
    return;
  }
  // The worker resets a saved profile that pointed at it; any unsaved edits in
  // the other fields are kept.
  const edits = readForm();
  renderCustomStyles(reply.styles);
  savedProfile = reply.profile;
  fillForm({ ...edits, resumeStyle: edits.resumeStyle === name ? savedProfile.resumeStyle : edits.resumeStyle });
  syncRemoveStyle();
  syncProfileButtons();
  showStyleStatus(`Removed "${name}".`, "saved");
});

// Typing, picking a model, or switching to Custom… all re-evaluate.
for (const f of PROFILE_TEXT_FIELDS) $(f).addEventListener("input", syncProfileButtons);
for (const f of PROFILE_CHECK_FIELDS) $(f).addEventListener("change", syncProfileButtons);
modelCustomEl.addEventListener("input", syncProfileButtons);
modelEl.addEventListener("change", () => {
  modelCustomEl.hidden = modelEl.value !== CUSTOM_MODEL;
  if (!modelCustomEl.hidden) modelCustomEl.focus();
  syncProfileButtons();
});
resumeStyleEl.addEventListener("change", () => {
  syncRemoveStyle();
  syncProfileButtons();
});
regionEl.addEventListener("change", syncProfileButtons);

saveProfileEl.addEventListener("click", async () => {
  const patch = readForm();

  if (modelEl.value === CUSTOM_MODEL && !patch.model) {
    profileStatusEl.className = "hint warn";
    profileStatusEl.textContent = "Enter a model id, or pick one from the list.";
    return;
  }

  saveProfileEl.disabled = true;
  const reply = await send({ type: "SET_PROFILE", patch });

  if (!reply.ok) {
    profileStatusEl.className = "hint warn";
    profileStatusEl.textContent = `Could not save: ${reply.error}`;
    saveProfileEl.disabled = false;
    return;
  }

  savedProfile = reply.profile;
  fillForm(savedProfile); // echo back what was actually stored, e.g. trimmed
  syncProfileButtons();
  noteProfileRegion(savedProfile);

  profileStatusEl.className = "hint saved";
  profileStatusEl.textContent = "Saved.";
  setTimeout(() => {
    if (!isDirty()) showKeyState(savedProfile.apiKey);
  }, 1500);
});

revertProfileEl.addEventListener("click", () => {
  if (savedProfile) fillForm(savedProfile);
  syncProfileButtons();
});

// ---------------------------------------------------------------------------
// Saved profiles
//
// A whole setup — prompt, master resume, fixed summary, style, region, country
// and applicant — kept under a name. Load fills the form and leaves it unsaved,
// so Save applies it and Revert undoes it, like any other edit. Save as stores
// the form under a name and makes it the active profile in one step. Templates
// ship with BidBot and cannot be deleted or overwritten. The API key is never
// part of a named profile: Load keeps whatever key is typed.
// ---------------------------------------------------------------------------

const savedProfilesEl = $("savedProfiles");
const loadSavedProfileEl = $("loadSavedProfile");
const deleteSavedProfileEl = $("deleteSavedProfile");
const profileNameEl = $("profileName");
const saveProfileAsEl = $("saveProfileAs");
const savedProfilesStatusEl = $("savedProfilesStatus");
const PLACEHOLDER_RE = /\{\{[A-Z0-9_]+\}\}/;

function showSavedProfilesStatus(text, kind = "") {
  savedProfilesStatusEl.hidden = !text;
  savedProfilesStatusEl.className = `hint ${kind}`.trim();
  savedProfilesStatusEl.textContent = text;
}

// Option values carry the kind, since a saved profile may share a name with
// nothing but a template is never shadowed: "saved:<name>" / "template:<name>".
function renderProfileList(lists, select) {
  const keep = select ?? savedProfilesEl.value;
  savedProfilesEl.replaceChildren();
  const group = (label, names, kind) => {
    if (!names?.length) return;
    const optgroup = document.createElement("optgroup");
    optgroup.label = label;
    for (const name of names) {
      const option = document.createElement("option");
      option.value = `${kind}:${name}`;
      option.textContent = name;
      optgroup.appendChild(option);
    }
    savedProfilesEl.appendChild(optgroup);
  };
  group("Your profiles", lists?.saved, "saved");
  group("Templates", lists?.templates, "template");
  if ([...savedProfilesEl.options].some((o) => o.value === keep)) savedProfilesEl.value = keep;
  syncSavedProfileButtons();
}

function selectedProfile() {
  const value = savedProfilesEl.value || "";
  const i = value.indexOf(":");
  if (i === -1) return null;
  return { template: value.slice(0, i) === "template", name: value.slice(i + 1) };
}

function syncSavedProfileButtons() {
  const picked = selectedProfile();
  loadSavedProfileEl.disabled = !picked;
  deleteSavedProfileEl.disabled = !picked || picked.template;
  saveProfileAsEl.disabled = !profileNameEl.value.trim();
}

savedProfilesEl.addEventListener("change", () => {
  syncSavedProfileButtons();
  showSavedProfilesStatus("");
});
profileNameEl.addEventListener("input", syncSavedProfileButtons);
profileNameEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !saveProfileAsEl.disabled) saveProfileAsEl.click();
});

loadSavedProfileEl.addEventListener("click", async () => {
  const picked = selectedProfile();
  if (!picked) return;
  loadSavedProfileEl.disabled = true;
  const reply = await send({ type: "LOAD_PROFILE", name: picked.name, template: picked.template });
  syncSavedProfileButtons();
  if (!reply.ok) {
    showSavedProfilesStatus(`Could not load: ${reply.error}`, "warn");
    return;
  }
  // What the profile does not set — and always the key — stays as typed.
  const edits = readForm();
  fillForm({ ...edits, ...reply.fields, apiKey: edits.apiKey });
  if (!picked.template) profileNameEl.value = picked.name;
  syncSavedProfileButtons();
  syncProfileButtons();

  const now = readForm();
  const unfilled = PLACEHOLDER_RE.test(now.masterResume) || PLACEHOLDER_RE.test(now.fixedSummary);
  showSavedProfilesStatus(
    unfilled
      ? `Loaded "${picked.name}". Replace the {{…}} placeholders in the master resume ` +
          "(ChatGPT setting), set the applicant, then Save — or Save as your own profile."
      : `Loaded "${picked.name}". Press Save to use it.`,
    unfilled ? "warn" : "dirty"
  );
});

saveProfileAsEl.addEventListener("click", async () => {
  const name = profileNameEl.value.trim();
  if (!name) return;
  const patch = readForm();
  if (modelEl.value === CUSTOM_MODEL && !patch.model) {
    showSavedProfilesStatus("Enter a model id, or pick one from the list.", "warn");
    return;
  }

  saveProfileAsEl.disabled = true;
  const reply = await send({ type: "SAVE_PROFILE_AS", name, profile: patch });
  syncSavedProfileButtons();
  if (!reply.ok) {
    showSavedProfilesStatus(`Could not save: ${reply.error}`, "warn");
    return;
  }

  savedProfile = reply.profile;
  fillForm(savedProfile);
  syncProfileButtons();
  renderProfileList(reply.profiles, `saved:${reply.name}`);
  noteProfileRegion(savedProfile);
  showSavedProfilesStatus(
    `${reply.replaced ? "Updated" : "Saved as"} "${reply.name}" — now the active profile.`,
    "saved"
  );
});

deleteSavedProfileEl.addEventListener("click", async () => {
  const picked = selectedProfile();
  if (!picked || picked.template) return;
  deleteSavedProfileEl.disabled = true;
  const reply = await send({ type: "DELETE_PROFILE", name: picked.name });
  if (!reply.ok) {
    syncSavedProfileButtons();
    showSavedProfilesStatus(`Could not delete: ${reply.error}`, "warn");
    return;
  }
  renderProfileList(reply.profiles);
  // The active profile is a separate copy, so it keeps working.
  showSavedProfilesStatus(`Deleted "${picked.name}". The active settings are unchanged.`, "saved");
});

// ---------------------------------------------------------------------------
// Automation
//
// Plans, the schedule and routing live in the worker; this tab shows them and
// sends each change as it is made. A plan is edited as a copy and saved whole
// with Save plan, so it is checked as one: every reason it cannot be saved is
// listed at once, each naming its step.
// ---------------------------------------------------------------------------

const automationStatusEl = $("automationStatus");
const automationPausedEl = $("automationPaused");
const graceMinutesEl = $("graceMinutes");
const resumeCapEl = $("resumeCap");
const applyCapEl = $("applyCap");
const usageTodayEl = $("usageToday");
const planListEl = $("planList");
const planListEmptyEl = $("planListEmpty");
const planStatusEl = $("planStatus");
const planEditorEl = $("planEditor");
const planNameEl = $("planName");
const planEnabledEl = $("planEnabled");
const planDaysEl = $("planDays");
const planTimesEl = $("planTimes");
const planStepsEl = $("planSteps");
const planErrorsEl = $("planErrors");
const nextRunEl = $("nextRun");

let automation = null; // the worker's last GET_AUTOMATION answer
let editingPlan = null; // the plan in the editor, as a working copy

const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Monday first, as a week is read
const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ROUTE = "__route__"; // the profile select's "Route by title"
const MAX_STEP_CAP = 50;

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
};

const sourceInfo = (key) => automation?.sources?.[key] || null;
const sourceLabel = (key) => sourceInfo(key)?.name || key;

function formatWhen(ms) {
  const d = new Date(ms);
  const now = new Date();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  if (d.toDateString() === now.toDateString()) return `today ${time}`;
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`;
  return `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${time}`;
}

function daysText(days) {
  const set = new Set(days);
  if (set.size === 7) return "every day";
  if (set.size === 5 && [1, 2, 3, 4, 5].every((d) => set.has(d))) return "Mon–Fri";
  if (set.size === 2 && set.has(0) && set.has(6)) return "weekends";
  return DAY_ORDER.filter((d) => set.has(d)).map((d) => DAY_LABELS[d]).join(", ") || "no days";
}

const scheduleText = (plan) =>
  plan.enabled ? `${daysText(plan.schedule.days)} · ${plan.schedule.times.join(", ") || "no times"}` : "Not scheduled";

const stepsText = (plan) =>
  plan.steps
    .map((s) => `${sourceLabel(s.source)}${s.titles.length > 1 ? ` ×${s.titles.length}` : ""}`)
    .join(" → ");

function showPlanStatus(text, kind = "") {
  planStatusEl.hidden = !text;
  planStatusEl.className = `hint ${kind}`.trim();
  planStatusEl.textContent = text;
}

// The Generate pane's one line about what runs next.
function renderNextRun(state) {
  let text = "";
  if (state?.running) text = `Plan running: ${state.running.planName}`;
  else if (state?.nextStart && !state.paused) {
    text = `Next scheduled run: ${formatWhen(state.nextStart.at)} · ${state.nextStart.planName}`;
  }
  nextRunEl.hidden = !text;
  nextRunEl.textContent = text;
}

// Today's resumes per applicant against the cap, and the tokens they cost.
function renderUsageToday(state) {
  const today = state.today || { resumes: {}, tokens: { total: 0 } };
  const counts = Object.entries(today.resumes)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([who, n]) => `${who} ${n}${n >= state.resumeCap ? " (cap reached)" : ""}`);
  const applied = Object.entries(today.applications || {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([who, n]) => `${who} ${n}${n >= state.applyCap ? " (cap reached)" : ""}`);
  usageTodayEl.textContent =
    (counts.length
      ? `Today: ${counts.join(" · ")} of ${state.resumeCap} · ${today.tokens.total.toLocaleString()} tokens`
      : "Today: no resumes written yet.") + (applied.length ? ` · applications: ${applied.join(" · ")} of ${state.applyCap}` : "");
}

function renderAutomation(state) {
  automation = state;
  automationPausedEl.checked = !!state.paused;
  if (document.activeElement !== graceMinutesEl) graceMinutesEl.value = state.graceMinutes;
  if (document.activeElement !== resumeCapEl) resumeCapEl.value = state.resumeCap;
  if (document.activeElement !== applyCapEl) applyCapEl.value = state.applyCap;
  renderUsageToday(state);

  automationStatusEl.className = "automation-status";
  if (state.running) {
    automationStatusEl.classList.add("live");
    automationStatusEl.textContent =
      `Running “${state.running.planName}” — search ${state.running.index + 1} of ${state.running.pairs}.`;
  } else if (state.paused) {
    automationStatusEl.textContent = "Paused — no plan starts on its own.";
  } else if (state.nextStart) {
    automationStatusEl.textContent = `Next start: ${formatWhen(state.nextStart.at)} · ${state.nextStart.planName}`;
  } else {
    automationStatusEl.textContent = "No plan is scheduled.";
  }
  renderNextRun(state);

  planListEl.replaceChildren();
  planListEmptyEl.hidden = state.plans.length > 0;
  for (const plan of state.plans) planListEl.append(planItem(plan));

  // The routing editor follows the stored routing, unless it holds an edit.
  if (!editingRouting || !routingDirty()) loadRoutingEditor();
}

// Changed since it was loaded into the editor — not since the last answer,
// which may carry new defaults that should simply replace an untouched copy.
const routingShape = (r) => JSON.stringify({ rules: r?.rules || [], fallback: r?.fallback || null });
const routingDirty = () => !!editingRouting && routingShape(editingRouting) !== routingBase;

function planItem(plan) {
  const runNow = el("button", { type: "button", textContent: "Run now", disabled: !!automation?.running });
  const edit = el("button", { type: "button", textContent: "Edit" });
  const del = el("button", { type: "button", className: "danger", textContent: "Delete" });

  runNow.addEventListener("click", async () => {
    runNow.disabled = true;
    const reply = await send({ type: "RUN_PLAN", id: plan.id });
    if (!reply.ok) {
      showPlanStatus(`Could not start “${plan.name}”: ${reply.error}`, "warn");
      runNow.disabled = false;
      return;
    }
    showPlanStatus(`Started “${plan.name}” — ${reply.pairs} search(es). Its progress shows on the Generate tab.`, "saved");
    await loadAutomation();
  });

  edit.addEventListener("click", () => openPlanEditor(plan));

  // Two clicks: a plan is a few minutes of setting up, and Delete sits next
  // to Edit.
  let armed = false;
  del.addEventListener("click", async () => {
    if (!armed) {
      armed = true;
      del.textContent = "Delete — sure?";
      setTimeout(() => {
        armed = false;
        del.textContent = "Delete";
      }, 4000);
      return;
    }
    const reply = await send({ type: "DELETE_PLAN", id: plan.id });
    if (!reply.ok) {
      showPlanStatus(`Could not delete: ${reply.error}`, "warn");
      return;
    }
    if (editingPlan?.id === plan.id) closePlanEditor();
    showPlanStatus(`Deleted “${plan.name}”.`, "saved");
    await loadAutomation();
  });

  return el(
    "li",
    { className: "plan" },
    el(
      "div",
      { className: "plan-head" },
      el("span", { className: "plan-name", textContent: plan.name }),
      el("span", { className: `plan-badge${plan.enabled ? " on" : ""}`, textContent: plan.enabled ? "On" : "Off" })
    ),
    el("p", { className: "plan-summary", textContent: scheduleText(plan) }),
    el("p", { className: "plan-summary", textContent: stepsText(plan) }),
    el("div", { className: "controls" }, runNow, edit, del)
  );
}

async function loadAutomation() {
  const reply = await send({ type: "GET_AUTOMATION" });
  if (!reply.ok) {
    automationStatusEl.textContent = `Could not read the plans: ${reply.error}`;
    return;
  }
  renderAutomation(reply);
  await loadHistory();
}

// ---- run history ------------------------------------------------------------------
//
// Newest first, each run one closed line: when, what, how it ended, what it
// saved. Opened, it lists every (step, title) with its counts and the reason
// for each failure, hold, skip or block. A clicked notification opens the
// panel on its entry.

const runHistoryEl = $("runHistory");
const runHistoryEmptyEl = $("runHistoryEmpty");
const runHistoryUnsentEl = $("runHistoryUnsent");

const COUNT_LABELS = [
  ["cards", "cards"],
  ["accepted", "new"],
  ["duplicates", "already applied"],
  ["notRemote", "not remote"],
  ["notCountry", "in another country"],
  ["generated", "written"],
  ["regenerated", "written again"],
  ["saved", "saved"],
  ["held", "held"],
  ["failed", "failed"],
  ["retries", "retries"],
  ["capped", "over the daily cap"]
];

const countsText = (counts) =>
  COUNT_LABELS.filter(([k]) => counts[k]).map(([k, label]) => `${counts[k]} ${label}`).join(" · ");

function runTotals(entry) {
  const totals = Object.fromEntries(COUNT_LABELS.map(([k]) => [k, 0]));
  for (const pair of entry.pairs || []) for (const [k] of COUNT_LABELS) totals[k] += pair[k] || 0;
  return totals;
}

const runName = (entry) => entry.planName || (entry.kind === "attended" ? "Start" : "Run");
const runKind = (entry) =>
  entry.kind !== "plan" ? "started by you" : entry.manual ? "Run now" : entry.slot ? `slot ${formatWhen(entry.slot)}` : "plan";

function pairItem(pair) {
  const name = [pair.step ? `Step ${pair.step}` : null, sourceLabel(pair.source), pair.title ? `“${pair.title}”` : null]
    .filter(Boolean)
    .join(" · ");
  const li = el("li", {}, el("span", { className: "run-pair-name", textContent: name }));
  if (pair.profile) li.append(` — ${pair.profile}`);
  li.append(el("div", { textContent: countsText(pair) || (pair.startedAt ? "nothing found" : "not run") }));
  if (pair.tokens?.total) li.append(el("div", { textContent: `${pair.tokens.total.toLocaleString()} tokens` }));
  for (const [flag, text] of [["blocked", "Blocked"], ["skipped", "Skipped"], ["note", "Note"]]) {
    if (pair[flag]) li.append(el("div", { className: "run-pair-flag", textContent: `${text}: ${pair[flag]}` }));
  }
  if (pair.reasons?.length) {
    li.append(
      el(
        "ul",
        { className: "run-reasons" },
        ...pair.reasons.map((r) =>
          el("li", { textContent: `${r.kind}${r.title ? ` · ${r.title}` : ""}${r.company ? ` (${r.company})` : ""}: ${r.reason}` })
        )
      )
    );
  }
  return li;
}

const APPLICATION_OUTCOMES = {
  confirmed: "applied",
  "needs-you": "needs you",
  "waiting-approval": "waiting for approval",
  "already-applied": "already applied",
  closed: "closed",
  "not-confirmed": "not confirmed"
};

// One application of a run: the job, where it was, and how it ended.
function applicationItem(app) {
  const job = [app.title, app.company ? `(${app.company})` : null].filter(Boolean).join(" ") || app.id;
  const li = el(
    "li",
    {},
    el("span", { className: `run-app-outcome ${app.outcome}`, textContent: APPLICATION_OUTCOMES[app.outcome] || app.outcome }),
    ` ${job}`
  );
  if (app.host) li.append(el("span", { className: "run-app-host", textContent: ` · ${app.host}` }));
  if (app.reason) li.append(el("div", { className: "run-app-reason", textContent: app.reason }));
  return li;
}

function historyItem(entry, focus) {
  const totals = runTotals(entry);
  const line = [`${totals.saved} saved`, `${totals.held} held`];
  // The same order as the notification (automation.js runSummary).
  const apps = entry.applications || [];
  if (apps.length) {
    const n = (outcome) => apps.filter((a) => a.outcome === outcome).length;
    line.push(`${n("confirmed")} applied`, `${n("needs-you")} need you`);
    if (n("waiting-approval")) line.push(`${n("waiting-approval")} waiting for approval`);
  }
  const blocked = (entry.pairs || []).filter((p) => p.blocked).map((p) => sourceLabel(p.source));
  if (blocked.length) line.push(`${[...new Set(blocked)].join(", ")} blocked`);
  if (entry.capReached?.length) line.push(`daily cap reached for ${entry.capReached.map((c) => c.applicant).join(", ")}`);
  if (entry.applyCapReached?.length) line.push(`application cap reached for ${entry.applyCapReached.map((c) => c.applicant).join(", ")}`);
  if (entry.outcome === "skipped" || entry.outcome === "missed") line.splice(0, line.length, entry.reason || "");

  const summary = el(
    "summary",
    {},
    el("span", { className: "run-when", textContent: `${formatWhen(entry.startedAt)} · ` }),
    el("strong", { textContent: runName(entry) }),
    " ",
    el("span", { className: `run-outcome ${entry.outcome}`, textContent: entry.outcome }),
    el("span", { className: "run-line", textContent: line.join(", ") })
  );

  const body = el("div", { className: "run-body" });
  const ended = entry.endedAt ? ` – ${new Date(entry.endedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}` : "";
  body.append(el("p", { textContent: `${runKind(entry)} · ${formatWhen(entry.startedAt)}${ended}` }));
  if (entry.reason && entry.outcome !== "skipped" && entry.outcome !== "missed") body.append(el("p", { textContent: entry.reason }));
  const all = countsText(totals);
  if (all) body.append(el("p", { textContent: `In all: ${all}` }));
  if (entry.tokens?.total) {
    body.append(el("p", { textContent: `OpenAI tokens: ${entry.tokens.total.toLocaleString()} (${entry.tokens.prompt.toLocaleString()} in, ${entry.tokens.completion.toLocaleString()} out)` }));
  }
  for (const c of entry.capReached || []) {
    body.append(el("p", { className: "run-pair-flag", textContent: `Daily cap of ${c.cap} reached for ${c.applicant} at ${formatWhen(c.at)}` }));
  }
  const hosts = applyHostTotals([entry]);
  if (hosts.length) body.append(el("p", { className: "run-hosts", textContent: `Saved jobs apply on: ${hostsText(hosts)}` }));
  if (entry.pairs?.length) body.append(el("ul", { className: "run-pairs" }, ...entry.pairs.map(pairItem)));
  for (const c of entry.applyCapReached || []) {
    body.append(el("p", { className: "run-pair-flag", textContent: `Application cap of ${c.cap} reached for ${c.applicant}` }));
  }
  if (apps.length) {
    body.append(
      el("p", { className: "run-apps-head", textContent: `Applications (${apps.length})` }),
      el("ul", { className: "run-apps" }, ...apps.map(applicationItem))
    );
  }

  const details = el("details", { open: entry.id === focus }, summary, body);
  const li = el("li", { className: entry.id === focus ? "focus" : "" }, details);
  li.dataset.id = entry.id;
  return li;
}

// { host: n } summed over entries, most first — the same sum automation.js
// makes for the worker.
function applyHostTotals(list) {
  const totals = {};
  for (const item of list || []) {
    for (const [host, n] of Object.entries(item?.applyHosts || {})) totals[host] = (totals[host] || 0) + n;
  }
  return Object.entries(totals).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

const hostsText = (hosts) => hosts.map(([host, n]) => `${host === "email" ? "by email" : host} ${n}`).join(" · ");

let historyFocus = null;

async function loadHistory() {
  const reply = await send({ type: "GET_HISTORY", take: true });
  if (!reply.ok) return;
  if (reply.focus) historyFocus = reply.focus;
  const entries = [...(reply.current ? [reply.current] : []), ...reply.history];
  runHistoryEl.replaceChildren(...entries.map((e) => historyItem(e, historyFocus)));
  runHistoryEmptyEl.hidden = entries.length > 0;
  // Across every run kept: where the saved jobs apply, most first. Adapters
  // are written in this order.
  const hosts = applyHostTotals(entries);
  $("applyHostSummary").hidden = !hosts.length;
  $("applyHostSummary").textContent = hosts.length ? `Saved jobs by where they apply, across these runs: ${hostsText(hosts)}` : "";
  runHistoryUnsentEl.hidden = !reply.unsent;
  runHistoryUnsentEl.textContent = reply.unsent
    ? `${reply.unsent} ${reply.unsent === 1 ? "entry has" : "entries have"} not reached the dashboard yet — sent after the next run that finds the backend running.`
    : "";
  if (reply.focus) showHistoryEntry(reply.focus);
}

// Opens Settings → Automation on one entry.
function showHistoryEntry(id) {
  historyFocus = id;
  const li = runHistoryEl.querySelector(`li[data-id="${CSS.escape(id)}"]`);
  if (!li) return;
  $("openSettings").click();
  $("subtab-automation").click();
  for (const other of runHistoryEl.children) other.classList.toggle("focus", other === li);
  li.querySelector("details").open = true;
  li.scrollIntoView({ block: "start" });
}

// ---- the plan editor --------------------------------------------------------

function defaultStep() {
  const source = jobSource && sourceInfo(jobSource) ? jobSource : Object.keys(automation?.sources || { ejobs: 1 })[0];
  const region = sourceInfo(source)?.region;
  const profile = automation?.profiles?.find((p) => p.region === region)?.name || null;
  return { source, titles: [], profile, route: false, cap: MAX_STEP_CAP, apply: true };
}

function openPlanEditor(plan) {
  editingPlan = plan
    ? structuredClone(plan)
    : { name: "", enabled: true, steps: [defaultStep()], schedule: { days: [1, 2, 3, 4, 5], times: ["08:30", "13:30"] } };
  planNameEl.value = editingPlan.name;
  planEnabledEl.checked = editingPlan.enabled;
  planTimesEl.value = editingPlan.schedule.times.join(", ");
  renderDays();
  renderSteps();
  planErrorsEl.hidden = true;
  planErrorsEl.replaceChildren();
  planEditorEl.hidden = false;
  showPlanStatus("");
  planNameEl.focus();
}

function closePlanEditor() {
  editingPlan = null;
  planEditorEl.hidden = true;
}

function renderDays() {
  planDaysEl.replaceChildren();
  for (const d of DAY_ORDER) {
    const box = el("input", { type: "checkbox", checked: editingPlan.schedule.days.includes(d), value: String(d) });
    box.addEventListener("change", () => {
      const days = new Set(editingPlan.schedule.days);
      box.checked ? days.add(d) : days.delete(d);
      editingPlan.schedule.days = [...days];
    });
    planDaysEl.append(el("label", {}, box, DAY_LABELS[d]));
  }
}

function boardSelect(step) {
  const select = el("select");
  for (const region of ["US", "EU"]) {
    const group = el("optgroup", { label: region === "US" ? "United States" : "Europe" });
    for (const [key, s] of Object.entries(automation?.sources || {})) {
      // A board serving both markets appears under both.
      if ([].concat(s.region || []).includes(region)) {
        group.append(el("option", { value: key, textContent: s.name }));
      }
    }
    select.append(group);
  }
  select.value = step.source;
  return select;
}

// Only the profiles of the board's region can write for it, and "Route by
// title" lets the job's title choose among them.
function fillProfileSelect(select, step) {
  // A board serving both markets takes a profile of either.
  const regions = [].concat(sourceInfo(step.source)?.region || []);
  const fitting = (automation?.profiles || []).filter((p) => regions.includes(p.region));
  select.replaceChildren();
  if (!fitting.length) {
    const which = regions.map((r) => (r === "EU" ? "EU" : "US")).join(" or ");
    select.append(el("option", { value: "", textContent: `No saved ${which} profile — save one under Profile` }));
  }
  for (const p of fitting) select.append(el("option", { value: p.name, textContent: p.name }));
  // Routing rules are kept per market, so a board serving both cannot route.
  if (regions.length < 2) {
    select.append(el("option", { value: ROUTE, textContent: "Route by title (Automation → routing)" }));
  }
  // A step already set to route, moved onto a board that cannot: shown
  // rather than silently swapped, so Save can say why.
  if (step.route && regions.length > 1) {
    select.prepend(el("option", { value: ROUTE, textContent: "Route by title (does not fit this board)" }));
  }
  if (step.route) select.value = ROUTE;
  else if (fitting.some((p) => p.name === step.profile)) select.value = step.profile;
  else {
    // A profile of the other region, or one since deleted: shown, so Save
    // can name it rather than quietly replacing it.
    if (step.profile) select.prepend(el("option", { value: step.profile, textContent: `${step.profile} (does not fit this board)` }));
    select.value = step.profile || (fitting[0]?.name ?? "");
    step.profile = select.value || null;
  }
}

const splitTitles = (text) =>
  String(text || "")
    .split(/[\n,]+/)
    .map((t) => t.replace(/\s+/g, " ").trim())
    .filter(Boolean);

function renderSteps() {
  planStepsEl.replaceChildren();
  editingPlan.steps.forEach((step, i) => {
    const board = boardSelect(step);
    const titles = el("textarea", {
      rows: 3,
      spellcheck: false,
      value: step.titles.join("\n"),
      placeholder: "One title per line, e.g.\nsoftware engineer\nfull stack engineer"
    });
    const profile = el("select");
    fillProfileSelect(profile, step);
    const cap = el("input", { type: "number", min: 1, max: MAX_STEP_CAP, value: step.cap, inputMode: "numeric" });
    const apply = el("input", { type: "checkbox", checked: step.apply !== false });

    const searchable = () => sourceInfo(step.source)?.searchable !== false;
    const titlesBlock = el("div", {}, el("span", { className: "field-label", textContent: "Titles to search" }), titles);
    titlesBlock.hidden = !searchable();

    board.addEventListener("change", () => {
      step.source = board.value;
      fillProfileSelect(profile, step);
      titlesBlock.hidden = !searchable();
    });
    titles.addEventListener("input", () => (step.titles = splitTitles(titles.value)));
    profile.addEventListener("change", () => {
      step.route = profile.value === ROUTE;
      step.profile = step.route ? null : profile.value || null;
    });
    cap.addEventListener("input", () => (step.cap = Number(cap.value)));
    apply.addEventListener("change", () => (step.apply = apply.checked));

    const move = (to) => {
      const [moved] = editingPlan.steps.splice(i, 1);
      editingPlan.steps.splice(to, 0, moved);
      renderSteps();
    };
    const up = el("button", { type: "button", textContent: "Move up", disabled: i === 0 });
    const down = el("button", { type: "button", textContent: "Move down", disabled: i === editingPlan.steps.length - 1 });
    const remove = el("button", { type: "button", className: "danger", textContent: "Remove", disabled: editingPlan.steps.length === 1 });
    up.addEventListener("click", () => move(i - 1));
    down.addEventListener("click", () => move(i + 1));
    remove.addEventListener("click", () => {
      editingPlan.steps.splice(i, 1);
      renderSteps();
    });

    planStepsEl.append(
      el(
        "li",
        { className: "plan-step" },
        el("div", { className: "plan-step-title" }),
        el("span", { className: "field-label", textContent: "Board" }),
        board,
        titlesBlock,
        el("span", { className: "field-label", textContent: "Profile" }),
        profile,
        el("span", { className: "field-label", textContent: `New jobs at most (1–${MAX_STEP_CAP})` }),
        cap,
        el("label", { className: "opt" }, apply, "Apply to the jobs it saves"),
        el("div", { className: "controls" }, up, down, remove)
      )
    );
    // Labels for the controls built above, for screen readers.
    board.setAttribute("aria-label", `Step ${i + 1} board`);
    titles.setAttribute("aria-label", `Step ${i + 1} titles`);
    profile.setAttribute("aria-label", `Step ${i + 1} profile`);
    cap.setAttribute("aria-label", `Step ${i + 1} new jobs at most`);
  });
}

$("newPlan").addEventListener("click", () => openPlanEditor(null));
$("cancelPlan").addEventListener("click", closePlanEditor);
$("addStep").addEventListener("click", () => {
  editingPlan.steps.push(defaultStep());
  renderSteps();
});

$("savePlan").addEventListener("click", async () => {
  editingPlan.name = planNameEl.value;
  editingPlan.enabled = planEnabledEl.checked;
  editingPlan.schedule.times = planTimesEl.value.split(",").map((t) => t.trim()).filter(Boolean);

  const reply = await send({ type: "SAVE_PLAN", plan: editingPlan });
  if (!reply.ok) {
    const errors = reply.errors?.length ? reply.errors.map((e) => e.message) : [reply.error];
    planErrorsEl.replaceChildren(...errors.map((text) => el("li", { textContent: text })));
    planErrorsEl.hidden = false;
    return;
  }
  const name = reply.plan.name;
  closePlanEditor();
  showPlanStatus(`Saved “${name}”.`, "saved");
  await loadAutomation();
});

automationPausedEl.addEventListener("change", async () => {
  const reply = await send({ type: "SET_AUTOMATION", patch: { paused: automationPausedEl.checked } });
  if (reply.ok) renderAutomation(reply);
});

graceMinutesEl.addEventListener("change", async () => {
  const reply = await send({ type: "SET_AUTOMATION", patch: { graceMinutes: Number(graceMinutesEl.value) } });
  if (reply.ok) renderAutomation(reply);
});

resumeCapEl.addEventListener("change", async () => {
  const reply = await send({ type: "SET_AUTOMATION", patch: { resumeCap: Number(resumeCapEl.value) } });
  if (reply.ok) renderAutomation(reply);
});

applyCapEl.addEventListener("change", async () => {
  const reply = await send({ type: "SET_AUTOMATION", patch: { applyCap: Number(applyCapEl.value) } });
  if (reply.ok) renderAutomation(reply);
});

// ---- routing --------------------------------------------------------------------
//
// One region at a time, edited as a working copy and saved whole. An EU region
// never edited shows the default rules the worker offers once a profile has
// been saved from each EU template.

const routingRegionEl = $("routingRegion");
const routingRulesEl = $("routingRules");
const routingFallbackEl = $("routingFallback");
const routingDefaultsEl = $("routingDefaults");
const routingErrorsEl = $("routingErrors");
const routingStatusEl = $("routingStatus");

let editingRouting = null; // { region, rules: [{ words: [...], profile }], fallback }
let routingBase = null; // the same, as loaded, to tell an edit from a refresh

function showRoutingStatus(text, kind = "") {
  routingStatusEl.hidden = !text;
  routingStatusEl.className = `hint ${kind}`.trim();
  routingStatusEl.textContent = text;
}

function regionProfiles(region) {
  return (automation?.profiles || []).filter((p) => p.region === region).map((p) => p.name);
}

function profileOptions(select, region, value, { blank = null } = {}) {
  select.replaceChildren();
  if (blank !== null) select.append(el("option", { value: "", textContent: blank }));
  const names = regionProfiles(region);
  for (const name of names) select.append(el("option", { value: name, textContent: name }));
  // A stored name that no longer fits is shown, so Save can name it.
  if (value && !names.includes(value)) select.append(el("option", { value, textContent: `${value} (not a saved ${region} profile)` }));
  select.value = value || "";
}

function loadRoutingEditor() {
  const region = routingRegionEl.value;
  const current = automation?.routing?.[region] || { rules: [], fallback: null };
  editingRouting = { region, rules: structuredClone(current.rules), fallback: current.fallback };
  routingBase = routingShape(editingRouting);
  routingDefaultsEl.hidden = !current.defaults;
  routingErrorsEl.hidden = true;
  renderRules();
}

function renderRules() {
  const { region } = editingRouting;
  routingRulesEl.replaceChildren();
  editingRouting.rules.forEach((rule, i) => {
    const words = el("input", { type: "text", spellcheck: false, value: rule.words.join(", "), placeholder: "e.g. data engineer, big data, etl" });
    const profile = el("select");
    profileOptions(profile, region, rule.profile, { blank: "Pick a profile" });
    words.addEventListener("input", () => (rule.words = words.value.split(",").map((w) => w.trim()).filter(Boolean)));
    profile.addEventListener("change", () => (rule.profile = profile.value));
    words.setAttribute("aria-label", `Rule ${i + 1} title words`);
    profile.setAttribute("aria-label", `Rule ${i + 1} profile`);

    const move = (to) => {
      const [moved] = editingRouting.rules.splice(i, 1);
      editingRouting.rules.splice(to, 0, moved);
      renderRules();
    };
    const up = el("button", { type: "button", textContent: "Move up", disabled: i === 0 });
    const down = el("button", { type: "button", textContent: "Move down", disabled: i === editingRouting.rules.length - 1 });
    const remove = el("button", { type: "button", className: "danger", textContent: "Remove" });
    up.addEventListener("click", () => move(i - 1));
    down.addEventListener("click", () => move(i + 1));
    remove.addEventListener("click", () => {
      editingRouting.rules.splice(i, 1);
      renderRules();
    });

    routingRulesEl.append(
      el(
        "li",
        { className: "plan-step" },
        el("div", { className: "plan-step-title" }),
        el("span", { className: "field-label", textContent: "Title words, separated by commas" }),
        words,
        el("span", { className: "field-label", textContent: "Send to" }),
        profile,
        el("div", { className: "controls" }, up, down, remove)
      )
    );
  });
  profileOptions(routingFallbackEl, region, editingRouting.fallback, { blank: "No fallback" });
}

routingRegionEl.addEventListener("change", () => {
  showRoutingStatus("");
  loadRoutingEditor();
});
routingFallbackEl.addEventListener("change", () => (editingRouting.fallback = routingFallbackEl.value || null));
$("addRule").addEventListener("click", () => {
  editingRouting.rules.push({ words: [], profile: regionProfiles(editingRouting.region)[0] || "" });
  renderRules();
});

$("saveRouting").addEventListener("click", async () => {
  const reply = await send({
    type: "SAVE_ROUTING",
    region: editingRouting.region,
    routing: { rules: editingRouting.rules, fallback: editingRouting.fallback }
  });
  if (!reply.ok) {
    const errors = reply.errors?.length ? reply.errors : [reply.error];
    routingErrorsEl.replaceChildren(...errors.map((text) => el("li", { textContent: text })));
    routingErrorsEl.hidden = false;
    return;
  }
  renderAutomation(reply);
  loadRoutingEditor();
  showRoutingStatus(`Saved ${editingRouting.region === "EU" ? "European" : "US"} routing.`, "saved");
});

// A run ending changes what is running and what runs next.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "RUN_ENDED") loadAutomation();
  if (msg?.type === "SHOW_RUN") {
    historyFocus = msg.id;
    loadHistory();
  }
  return false;
});

// ---------------------------------------------------------------------------
// Tabs
//
// Two independent strips share this wiring: the top-level Generate/Job bid
// pair, and the ChatGPT setting/Resume style pair inside the settings screen.
// Each is wired separately so arrow-key navigation stays scoped to its own
// strip — switching between the settings tabs must not also step through
// Generate/Job bid.
//
// Switching only shows and hides. The feed keeps streaming into the Generate
// pane while the Job bid tab is in front, and an edit in the master resume
// survives a trip to the Resume style tab, because the panes are still in the
// document, just not displayed.
// ---------------------------------------------------------------------------

function wireTabStrip(listEl, { onSelect } = {}) {
  const strip = [...listEl.querySelectorAll('[role="tab"]')];

  function select(tab) {
    onSelect?.(tab);
    for (const t of strip) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1; // one stop in the tab order, arrows move within
      $(t.getAttribute("aria-controls")).hidden = !on;
    }
  }

  for (const tab of strip) {
    tab.addEventListener("click", () => select(tab));

    tab.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const next = strip[(strip.indexOf(tab) + step + strip.length) % strip.length];
      select(next);
      next.focus();
    });
  }

  return { tabs: strip, select };
}

const mainTabs = wireTabStrip($("mainTabs"), {
  // Picking a top-level tab also leaves the settings screen, if it is open.
  onSelect: (tab) => {
    $("pane-profile").hidden = true;
    $("openSettings").setAttribute("aria-expanded", "false");
    if (tab.id === "tab-bid") loadApplying();
  }
});

// Automation saves each plan on its own, so the profile's Save and Revert are
// hidden there; switching to it also brings its plans up to date.
wireTabStrip($("settingsTabs"), {
  onSelect: (tab) => {
    const automationTab = tab.id === "subtab-automation";
    $("profileActions").hidden = automationTab;
    $("profileStatus").hidden = automationTab;
    if (automationTab) loadAutomation();
  }
});

// ---------------------------------------------------------------------------
// Settings
//
// Not a top-level tab: the button on the Generate pane opens this screen in
// place of the feed, and Back — or picking Generate/Job bid — closes it again.
// Like a tab switch it only shows and hides, so the feed keeps streaming and
// an unsaved edit in either settings tab survives a trip back to the list.
// ---------------------------------------------------------------------------

const settingsPaneEl = $("pane-profile");
const openSettingsEl = $("openSettings");
const closeSettingsEl = $("closeSettings");

function showSettings(open) {
  settingsPaneEl.hidden = !open;
  openSettingsEl.setAttribute("aria-expanded", String(open));
  const current = mainTabs.tabs.find((t) => t.getAttribute("aria-selected") === "true") || mainTabs.tabs[0];
  $(current.getAttribute("aria-controls")).hidden = open;
}

openSettingsEl.addEventListener("click", () => {
  showSettings(true);
  closeSettingsEl.focus();
});

closeSettingsEl.addEventListener("click", () => {
  showSettings(false);
  openSettingsEl.focus();
});

// ---------------------------------------------------------------------------
// Job bid: the application queue
//
// What the queue holds, by where each job stands: Needs you first (with an
// answer box for a question BidBot may not answer, and the drafted email for
// a posting that takes applications by email), then what waits for Approve,
// the queue itself, saved jobs that can be applied to by hand, what has been
// applied with its receipt, and each site's mode. The worker announces every
// change (APPLY_UPDATE); the pane reads the whole state again.
// ---------------------------------------------------------------------------

const COLLECTOR = "http://localhost:4500";

const NEED_LABELS = {
  signin: "Sign-in required",
  account: "Account required",
  challenge: "Challenge",
  code: "Verification code",
  assessment: "Assessment",
  excluded: "Excluded site",
  language: "Language",
  question: "Question to answer",
  validation: "Validation error",
  "not-kept": "Value not kept",
  "no-submit": "No submit control",
  "not-confirmed": "Not confirmed",
  "no-form": "No application form",
  email: "Apply by email",
  check: "Final check failed",
  assist: "Assist: submit it yourself",
  stuck: "No progress",
  files: "Files",
  profile: "Profile missing",
  error: "Error"
};

const STATE_LABELS = {
  queued: "Queued",
  opening: "Opening the posting",
  filling: "Filling the form",
  ready: "Filled — checking",
  submitting: "Submitting",
  held: "Waits for review in the dashboard"
};

const MODE_NAMES = { automatic: "Automatic", supervised: "Supervised", assist: "Assist" };

const applyStatusEl = $("applyStatus");
let applyLoadTimer = null;

function showApplyStatus(text, kind = "") {
  applyStatusEl.textContent = text;
  applyStatusEl.className = `hint ${kind}`;
  applyStatusEl.hidden = !text;
}

const hostOfUrl = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

function applyHead(job) {
  return el(
    "div",
    { className: "plan-head" },
    el("span", { className: "plan-name", textContent: `${job.title || "Untitled"}${job.company ? ` — ${job.company}` : ""}` }),
    el("span", { className: "plan-badge", textContent: job.host || hostOfUrl(job.url || job.href) || "—" })
  );
}

function button(action, text, { primary = false } = {}) {
  const b = el("button", { type: "button", textContent: text, className: primary ? "primary" : "" });
  b.dataset.action = action;
  return b;
}

function needItem(job) {
  const kind = job.need?.kind || "error";
  const li = el("li");
  li.dataset.id = job.id;
  li.dataset.kind = kind;
  li.append(
    applyHead(job),
    el(
      "p",
      { className: "plan-summary" },
      el("span", { className: "apply-kind", textContent: NEED_LABELS[kind] || kind }),
      job.need?.reason ? ` — ${job.need.reason}` : ""
    )
  );

  if (kind === "question") {
    (job.need.questions || []).forEach((q, i) => {
      const id = `answer-${job.id}-${i}`;
      // A file or a video is put in on the page itself, not typed here.
      if (q.kind === "file") {
        li.append(
          el("div", { className: "apply-question" }, el("span", { className: "field-label", textContent: q.question }), el("span", { className: "in-tab", textContent: " — in the tab" }))
        );
        return;
      }
      const input = q.options?.length
        ? el("select", { id }, el("option", { value: "", textContent: "Choose…" }), ...q.options.map((o) => el("option", { value: o, textContent: o })))
        : el("input", { id, type: "text", autocomplete: "off" });
      input.dataset.question = q.question;
      input.className = "apply-answer";
      li.append(el("div", { className: "apply-question" }, el("label", { className: "field-label", htmlFor: id, textContent: q.question }), input));
    });
    const remember = el("input", { type: "checkbox", checked: true, className: "apply-remember" });
    li.append(el("label", { className: "opt" }, remember, " Remember for later forms"));
  }

  if (kind === "email" && job.need.email) {
    const e = job.need.email;
    const mailto = `mailto:${e.to}?subject=${encodeURIComponent(e.subject)}&body=${encodeURIComponent(e.body)}`;
    li.append(
      el(
        "div",
        { className: "apply-email" },
        el("div", {}, "To: ", el("a", { href: mailto, textContent: e.to, className: "apply-mailto" })),
        el("div", { textContent: `Subject: ${e.subject}`, className: "apply-subject" }),
        el("textarea", { readOnly: true, value: e.body, className: "apply-body", rows: 5 }),
        el(
          "ul",
          { className: "apply-files" },
          ...(job.need.files || []).map((f) => el("li", {}, el("a", { href: f.url, target: "_blank", rel: "noopener", textContent: f.name })))
        )
      )
    );
  }

  const controls = el("div", { className: "controls" });
  if (job.tabId != null || job.url) controls.append(button("open", job.tabId != null ? "Open tab" : "Reopen"));
  if (!["email", "excluded", "profile"].includes(kind)) {
    controls.append(button("continue", kind === "not-confirmed" ? "Check again" : "Continue", { primary: true }));
  }
  controls.append(button("mark", "Mark applied"), button("dismiss", "Dismiss"));
  li.append(controls);
  return li;
}

function approvalItem(job) {
  const li = el("li");
  li.dataset.id = job.id;
  const filled = (job.fields || []).filter((f) => f.kept !== false && f.answer).length;
  li.append(
    applyHead(job),
    el("p", { className: "plan-summary" }, el("span", { className: "apply-kind waiting", textContent: "Filled" }), ` — ${filled} field(s), ${job.files?.length || 0} file(s)`),
    el("div", { className: "controls" }, button("open", "Open tab"), button("approve", "Approve", { primary: true }), button("dismiss", "Dismiss"))
  );
  return li;
}

function queueItem(job) {
  const li = el("li");
  li.dataset.id = job.id;
  li.append(
    applyHead(job),
    el("p", { className: "plan-summary", textContent: `${STATE_LABELS[job.state] || job.state}${job.reason && job.state !== "held" ? ` — ${job.reason}` : ""}` })
  );
  if (job.state === "queued" || job.state === "held") li.append(el("div", { className: "controls" }, button("dismiss", "Remove")));
  return li;
}

function appliedItem(job) {
  const li = el("li");
  li.dataset.id = job.id;
  const when = job.finishedAt ? formatWhen(job.finishedAt) : "";
  const line =
    job.state === "confirmed"
      ? `Applied by ${job.submittedBy === "person" ? "you" : "BidBot"}${when ? ` · ${when}` : ""}`
      : job.state === "already-applied"
        ? `Already applied, by you${job.reason ? ` — ${job.reason}` : ""}`
        : job.state === "closed"
          ? `Closed${job.reason ? ` — ${job.reason}` : ""}`
          : `${job.state}${job.reason ? ` — ${job.reason}` : ""}`;
  li.append(applyHead(job), el("p", { className: "plan-summary" }, el("span", { className: "apply-kind done", textContent: line })));
  if (job.receiptId) {
    li.append(
      el("div", { className: "controls" }, el("a", { href: `${COLLECTOR}/api/applications/${job.receiptId}/view`, target: "_blank", rel: "noopener", textContent: "Receipt", className: "receipt-link" }))
    );
  }
  return li;
}

function savedItem(job) {
  const li = el("li");
  li.dataset.key = job.key;
  li.append(
    applyHead({ ...job, host: job.host }),
    el("p", { className: "plan-summary", textContent: job.kind === "email" ? "Applies by email" : job.kind === "excluded" ? "Applies through an excluded site" : `Record #${job.recordId}` }),
    el("div", { className: "controls" }, button("apply", "Apply"))
  );
  return li;
}

function siteItem(host, site, mode) {
  const li = el("li");
  li.dataset.host = host;
  const select = el("select", { className: "site-mode" }, ...Object.entries(MODE_NAMES).map(([value, textContent]) => el("option", { value, textContent })));
  select.setAttribute("aria-label", `Mode for ${host}`);
  select.value = mode;
  const note = site?.by === "breaker" ? " · switched by three failures" : site?.failures ? ` · ${site.failures} failure(s) in a row` : "";
  li.append(el("span", { className: "site-host", textContent: `${host}${note}` }), select);
  return li;
}

function fillList(listId, emptyId, items) {
  $(listId).replaceChildren(...items);
  if (emptyId) $(emptyId).hidden = items.length > 0;
}

function renderApplying(state) {
  const jobs = state.jobs || [];
  const by = (states) => jobs.filter((j) => states.includes(j.state));
  const recent = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0);

  const needs = by(["needs-you"]).sort((a, b) => (b.need?.at || 0) - (a.need?.at || 0));
  const waiting = by(["waiting-approval"]).sort(recent);
  const queued = [...by(["queued", "opening", "filling", "ready", "submitting"]), ...(state.held || [])];
  const applied = by(["confirmed", "already-applied", "closed"]).sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0)).slice(0, 30);
  const taken = new Set([...jobs.filter((j) => j.state !== "dismissed" && j.state !== "skipped"), ...(state.held || [])].map((j) => j.recordId));
  const saved = (state.saved || []).filter((j) => !taken.has(j.recordId));

  $("needsCount").textContent = String(needs.length);
  $("approvalCount").textContent = String(waiting.length);
  $("applyQueueCount").textContent = String(queued.length);
  fillList("needsList", "needsEmpty", needs.map(needItem));
  fillList("approvalList", "approvalEmpty", waiting.map(approvalItem));
  fillList("applyQueueList", "applyQueueEmpty", queued.map(queueItem));
  fillList("savedApplyList", null, saved.map(savedItem));
  fillList("appliedList", "appliedEmpty", applied.map(appliedItem));

  const adapters = new Set((state.adapters || []).flatMap((a) => a.hosts));
  const hosts = [...new Set([...Object.keys(state.sites || {}), ...jobs.map((j) => j.host).filter(Boolean)])].sort();
  fillList(
    "siteModeList",
    "siteModeEmpty",
    hosts.map((h) => siteItem(h, state.sites?.[h], state.sites?.[h]?.mode || (adapters.has(h) && !state.guard ? "automatic" : "supervised")))
  );

  const counts = Object.entries(state.today?.applications || {}).map(([who, n]) => `${who} ${n}`);
  const last = state.lastSubmitAt ? ` · last submission ${formatWhen(state.lastSubmitAt)}` : "";
  $("applySummary").textContent = `Applications today: ${counts.length ? counts.join(" · ") : "none yet"} · cap ${state.cap} per applicant${last}.`;
}

async function loadApplying() {
  const reply = await send({ type: "APPLY_STATE" });
  if (!reply.ok) {
    showApplyStatus(`Could not read the queue: ${reply.error}`, "warn");
    return;
  }
  renderApplying(reply);
}

function scheduleApplyLoad() {
  clearTimeout(applyLoadTimer);
  applyLoadTimer = setTimeout(loadApplying, 150);
}

async function applyAction(message, done) {
  const reply = await send(message);
  showApplyStatus(reply.ok ? done : reply.error || "That did not work.", reply.ok ? "saved" : "warn");
  await loadApplying();
  return reply;
}

$("pane-bid").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-action]");
  if (!b) return;
  const li = b.closest("li");
  const id = li?.dataset.id;
  switch (b.dataset.action) {
    case "open":
      await applyAction({ type: "APPLY_OPEN", id }, "Opened.");
      break;
    case "continue": {
      const answers = [...li.querySelectorAll(".apply-answer")].map((input) => ({ question: input.dataset.question, answer: input.value.trim() }));
      if (answers.some((a) => !a.answer)) {
        showApplyStatus("Answer each question first.", "warn");
        return;
      }
      const remember = li.querySelector(".apply-remember")?.checked !== false;
      await applyAction({ type: "APPLY_CONTINUE", id, answers, remember }, answers.length && remember ? "Answer stored; carrying on." : "Carrying on.");
      break;
    }
    case "approve":
      await applyAction({ type: "APPLY_APPROVE", id }, "Approved: submitting.");
      break;
    case "mark":
      await applyAction({ type: "APPLY_MARK", id }, "Marked applied, by you.");
      break;
    case "dismiss":
      await applyAction({ type: "APPLY_DISMISS", id }, "Removed.");
      break;
    case "apply":
      await applyAction({ type: "APPLY_JOB", key: li.dataset.key }, "Queued.");
      break;
  }
});

$("siteModeList").addEventListener("change", async (e) => {
  const select = e.target.closest("select.site-mode");
  if (!select) return;
  const host = select.closest("li").dataset.host;
  await applyAction({ type: "APPLY_SITE_MODE", host, mode: select.value }, `${host} is now ${MODE_NAMES[select.value].toLowerCase()}.`);
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "APPLY_UPDATE" || msg?.type === "APPLY_SITES") scheduleApplyLoad();
  if (msg?.type === "SHOW_PANE" && msg.pane === "bid") mainTabs.select($("tab-bid"));
  return false;
});

// Filling an employer's own careers site needs the person's say-so for every
// site, asked once.
const ALL_SITES = { origins: ["https://*/*", "http://*/*"] };

async function syncAllowAllSites() {
  let on = false;
  try {
    on = !!(await chrome.permissions.contains(ALL_SITES));
  } catch {
    on = false;
  }
  $("allowAllSites").disabled = on;
  $("allowAllSitesStatus").textContent = on ? "Allowed." : "Not allowed yet.";
}

$("allowAllSites").addEventListener("click", async () => {
  try {
    await chrome.permissions.request(ALL_SITES);
  } catch (err) {
    $("allowAllSitesStatus").textContent = err?.message || String(err);
    return;
  }
  syncAllowAllSites();
});

syncAllowAllSites();
if (/pane=bid/.test(location.hash)) mainTabs.select($("tab-bid"));

// ---------------------------------------------------------------------------
// Theme
//
// Light by default; dark is an explicit, saved choice, not a system-preference
// follow — the panel should not flip on you just because the OS theme does.
// Applying is nothing but a data-theme attribute on <html>: sidepanel.css
// holds both palettes as custom properties, so nothing here touches a color.
// ---------------------------------------------------------------------------

const themeToggleEl = $("themeToggle");
const iconMoonEl = $("iconMoon");
const iconSunEl = $("iconSun");

function applyTheme(theme) {
  const dark = theme === "dark";
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  themeToggleEl.setAttribute("aria-pressed", String(dark));
  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  themeToggleEl.setAttribute("aria-label", label);
  themeToggleEl.title = label;
  // The icon shown is the mode a click would switch TO, matching the label.
  iconMoonEl.hidden = dark;
  iconSunEl.hidden = !dark;
}

themeToggleEl.addEventListener("click", async () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(next); // instant — do not wait on the storage round trip to flip
  await send({ type: "SET_THEME", theme: next });
});

async function loadTheme() {
  const reply = await send({ type: "GET_THEME" });
  applyTheme(reply.ok && reply.theme === "dark" ? "dark" : "light");
}

loadTheme();

// ---------------------------------------------------------------------------
// Refill from storage on open, so reopening the panel is not a blank slate.
// ---------------------------------------------------------------------------

async function init() {
  const state = await send({ type: "GET_STATE" });

  if (!state.ok) {
    setStatus(`Error: ${state.error}`, "err");
    return;
  }

  for (const job of state.jobs) addJob(job, { animate: false });
  await loadProfile();
  await loadAutomation();
  updateCount();

  if (rendered.size) setStatus(`${rendered.size} from the last run · press Start to resume`);
  else setStatus("Idle.");
}

init();
