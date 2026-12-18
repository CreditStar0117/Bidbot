// Bid plans, their schedule and title routing — the rules only.
//
// Nothing here calls chrome.*: the service worker imports this module and
// supplies storage, tabs and alarms itself, and the tests import the same
// file with nothing stubbed. Every function is a plain function of its
// arguments, times included, so a schedule can be checked against any clock.

// ---------------------------------------------------------------------------
// Plans
//
// A plan is an ordered list of steps. A step is one board, the titles to
// search there one after another, the profile its resumes are written with
// (one saved profile, or "route by title" to let the job's title choose), a
// cap on the new jobs it may collect, and whether the jobs it saves are
// applied to.
//
//   {
//     id, name, enabled,
//     steps: [{ source, titles: [...], profile: "EU · Full stack" | null,
//               route: false, cap: 50, apply: true }],
//     schedule: { days: [1, 2, 3, 4, 5], times: ["08:30", "13:30"] }
//   }
//
// Days are getDay() numbers (0 is Sunday); times are local, 24-hour.
// ---------------------------------------------------------------------------

export const MAX_STEP_CAP = 50;
export const DEFAULT_STEP_CAP = 50;
export const MAX_PLAN_NAME = 60;
export const MAX_STEPS = 20;
export const MAX_TITLES = 10;
export const DEFAULT_DAYS = [1, 2, 3, 4, 5];
export const DEFAULT_TIMES = ["08:30", "13:30"];
export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export function parseTime(text) {
  const m = TIME_RE.exec(String(text || "").trim());
  return m ? { h: Number(m[1]), m: Number(m[2]) } : null;
}

const pad = (n) => String(n).padStart(2, "0");
const formatTime = ({ h, m }) => `${pad(h)}:${pad(m)}`;

const cleanTitles = (titles) =>
  [...new Set([].concat(titles || []).map((t) => String(t || "").replace(/\s+/g, " ").trim()).filter(Boolean))];

const newId = () => `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// What the panel sent, in the stored shape. Never throws: anything malformed
// is either dropped (a blank title) or left for validatePlan to name.
export function normalizePlan(input) {
  const steps = [].concat(input?.steps || []).map((s) => {
    const route = !!s?.route;
    const cap = Math.trunc(Number(s?.cap));
    return {
      source: String(s?.source || "").trim(),
      titles: cleanTitles(s?.titles),
      profile: route ? null : String(s?.profile || "").trim() || null,
      route,
      cap: Number.isFinite(cap) && cap > 0 ? cap : DEFAULT_STEP_CAP,
      // On for a new step: a plan bids from fetching to submitting unless a
      // step is told otherwise.
      apply: s?.apply !== false
    };
  });

  const days = [...new Set([].concat(input?.schedule?.days ?? DEFAULT_DAYS).map(Number))]
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    .sort((a, b) => a - b);
  const times = [...new Set([].concat(input?.schedule?.times ?? DEFAULT_TIMES).map((t) => String(t || "").trim()))]
    .filter(Boolean)
    .map((t) => (parseTime(t) ? formatTime(parseTime(t)) : t))
    .sort();

  return {
    id: String(input?.id || "").trim() || newId(),
    name: String(input?.name || "").replace(/\s+/g, " ").trim().slice(0, MAX_PLAN_NAME),
    enabled: input?.enabled !== false,
    steps,
    schedule: { days, times }
  };
}

// Every reason the plan cannot be saved, each naming its step, so the panel
// can show them all at once instead of one per Save.
//
//   sources:  the worker's SOURCES table ({ key: { name, region, script } }),
//             where `region` is one market or, for a board serving both, a
//             list of them
//   profiles: saved profiles by name ({ name: { region, ... } })
//   routing:  routing by region, as routingFor() reads it
export function validatePlan(plan, { sources, profiles, routing }) {
  const errors = [];
  const regionName = { US: "US", EU: "European" };
  // A board serves one market, or — Glassdoor alone — both.
  const regionsOf = (source) => [].concat(source?.region || []);
  const serves = (source) => regionsOf(source).map((r) => regionName[r]).join(" and ");

  if (!plan.name) errors.push({ step: null, message: "the plan needs a name" });
  if (!plan.steps.length) errors.push({ step: null, message: "the plan has no steps" });
  if (plan.steps.length > MAX_STEPS) errors.push({ step: null, message: `a plan holds at most ${MAX_STEPS} steps` });

  plan.steps.forEach((step, i) => {
    const n = i + 1;
    const source = Object.hasOwn(sources, step.source) ? sources[step.source] : null;
    const label = `Step ${n}${source ? ` (${source.name})` : ""}`;
    const fail = (message) => errors.push({ step: n, message: `${label}: ${message}` });

    if (!source || !source.script) {
      fail(`"${step.source || "no board"}" is not a board BidBot can read`);
      return;
    }
    // Every board but Jobright searches by title; Jobright's feed has none.
    if (source.searchable !== false && !step.titles.length) fail("add at least one title to search");
    if (step.titles.length > MAX_TITLES) fail(`at most ${MAX_TITLES} titles per step`);
    if (step.cap < 1 || step.cap > MAX_STEP_CAP) fail(`the cap must be between 1 and ${MAX_STEP_CAP}`);

    // Each profile this step can write with, and why it is there.
    const chosen = [];
    if (step.route && regionsOf(source).length > 1) {
      // Routing rules are kept per market, and a board serving both gives no
      // way to say which set a title should be read against.
      fail(`${source.name} bids on ${serves(source)} jobs, so route by title cannot tell which rules to use — pick a saved profile`);
    } else if (step.route) {
      const region = regionsOf(source)[0];
      const r = routingFor(routing, region);
      if (!r.fallback) fail(`route by title needs a fallback profile for ${regionName[region]} jobs — set it under Automation → Routing`);
      for (const rule of r.rules) chosen.push({ name: rule.profile, why: `routing rule "${rule.words.join(", ")}"` });
      if (r.fallback) chosen.push({ name: r.fallback, why: "the routing fallback" });
    } else if (!step.profile) {
      fail("pick a saved profile, or route by title");
    } else {
      chosen.push({ name: step.profile, why: "its profile" });
    }

    for (const { name, why } of chosen) {
      if (!Object.hasOwn(profiles, name)) {
        fail(`${why} names "${name}", which is not a saved profile`);
        continue;
      }
      const region = profiles[name].region === "EU" ? "EU" : "US";
      if (!regionsOf(source).includes(region)) {
        fail(
          `${source.name} is a ${serves(source)} board, but ${why} "${name}" bids on ` +
            `${regionName[region]} jobs`
        );
      }
    }
  });

  const { days, times } = plan.schedule;
  if (plan.enabled) {
    if (!days.length) errors.push({ step: null, message: "pick at least one day for the schedule" });
    if (!times.length) errors.push({ step: null, message: "add at least one start time" });
  }
  for (const t of times) {
    if (!parseTime(t)) errors.push({ step: null, message: `"${t}" is not a time — use 24-hour HH:MM, e.g. 08:30` });
  }
  return errors;
}

// The titles typed into the panel's search field. "Software Engineer, Java
// Engineer" is two searches: commas, semicolons and new lines separate them,
// and the same title twice, in any case, is searched once.
export function splitSearchTitles(input) {
  const seen = new Set();
  const out = [];
  for (const raw of [].concat(input ?? []).flatMap((t) => String(t ?? "").split(/[\n,;]+/))) {
    const title = raw.replace(/\s+/g, " ").trim();
    if (!title || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    out.push(title);
  }
  return out;
}

// A Start with several titles runs as a plan of its own that is never saved:
// one step per title on the board picked, so each title gets the list a
// single Start gets. Written with the active profile (profile null), and
// never applied to.
export function titlesPlan({ source, boardName = null, titles }) {
  return {
    id: null,
    name: `${boardName || source} · ${titles.length} titles`,
    enabled: false,
    adhoc: true,
    steps: titles.map((title) => ({
      source,
      titles: [title],
      profile: null,
      route: false,
      cap: DEFAULT_STEP_CAP,
      apply: false
    })),
    schedule: { days: [], times: [] }
  };
}

// The plan as the runs it is made of: every (step, title) pair, in order. A
// step on a board with no search (Jobright) is one pair with no title.
export function planPairs(plan) {
  const pairs = [];
  plan.steps.forEach((step, i) => {
    const titles = step.titles.length ? step.titles : [""];
    for (const title of titles) pairs.push({ step: i, title });
  });
  return pairs;
}

// ---------------------------------------------------------------------------
// Schedule
//
// A slot is one start time on one scheduled day, in local time. The worker
// remembers, per plan, the last slot it dealt with; every slot after that and
// up to now is due. Of those, the latest still inside the grace window runs
// and the rest are recorded as missed — a machine that slept through two
// slots runs once when it wakes, not twice.
// ---------------------------------------------------------------------------

export const DEFAULT_GRACE_MINUTES = 120;
const DAY_MS = 24 * 60 * 60 * 1000;
// How far back a long-closed browser is looked at: a week of missed slots is
// enough to report, and stops a year-old marker from walking every day since.
const LOOKBACK_DAYS = 8;

function slotsOnDay(plan, dayStart) {
  const date = new Date(dayStart);
  if (!plan.schedule.days.includes(date.getDay())) return [];
  return plan.schedule.times
    .map(parseTime)
    .filter(Boolean)
    .map(({ h, m }) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), h, m).getTime());
}

const startOfDay = (ms) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

// Local midnights from `fromMs`'s day to `toMs`'s day, each by the calendar
// rather than by adding 24 hours, so a daylight-saving change cannot skip or
// repeat a day.
function* daysBetween(fromMs, toMs) {
  const from = new Date(startOfDay(fromMs));
  for (let d = from; d.getTime() <= toMs; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    yield d.getTime();
  }
}

// Slots after `fromMs` (exclusive) up to `toMs` (inclusive), oldest first.
export function slotsBetween(plan, fromMs, toMs) {
  const from = Math.max(fromMs, toMs - LOOKBACK_DAYS * DAY_MS);
  const out = [];
  for (const day of daysBetween(from, toMs)) {
    for (const t of slotsOnDay(plan, day)) if (t > fromMs && t <= toMs) out.push(t);
  }
  return out.sort((a, b) => a - b);
}

// The first slot strictly after `afterMs`, or null for a plan with no days or
// times.
export function nextSlotAfter(plan, afterMs) {
  if (!plan.schedule.days.length || !plan.schedule.times.some(parseTime)) return null;
  for (const day of daysBetween(afterMs, afterMs + LOOKBACK_DAYS * DAY_MS)) {
    const next = slotsOnDay(plan, day)
      .filter((t) => t > afterMs)
      .sort((a, b) => a - b)[0];
    if (next) return next;
  }
  return null;
}

// What to do about the slots due since the last one dealt with.
//   run:    the slot to start now, if any is still inside the grace window
//   missed: every other due slot, each to be recorded as missed
export function dueSlots(plan, lastMs, nowMs, graceMinutes = DEFAULT_GRACE_MINUTES) {
  const due = slotsBetween(plan, lastMs, nowMs);
  if (!due.length) return { run: null, missed: [] };
  const latest = due[due.length - 1];
  const inGrace = nowMs - latest <= graceMinutes * 60 * 1000;
  return {
    run: inGrace ? latest : null,
    missed: inGrace ? due.slice(0, -1) : due
  };
}

// The next start across every enabled plan, for the alarm and for the
// Generate pane's "next run" line.
export function nextStart(plans, afterMs) {
  let best = null;
  for (const plan of plans) {
    if (!plan.enabled) continue;
    const at = nextSlotAfter(plan, afterMs);
    if (at !== null && (best === null || at < best.at)) best = { planId: plan.id, planName: plan.name, at };
  }
  return best;
}

// ---------------------------------------------------------------------------
// Routing
//
// Each region has an ordered list of rules — a set of title words and the
// saved profile they send a job to — and a fallback profile. A job takes the
// profile of the first rule any of whose words match its title, by the same
// whole-word rule the boards search with; with none, the fallback.
// ---------------------------------------------------------------------------

// The boards' title rule (content-eu-kit.js titleMatcher): every word, in
// order, each at a word start, with at most one other word between two of
// them. Accents are ignored.
export function titleMatcher(words) {
  const parts = String(words || "")
    .toLowerCase()
    .split(/[^a-z0-9+#]+/)
    .filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!parts.length) return () => false;
  const re = new RegExp(`(?:^|[^a-z0-9])${parts.join("(?:[^a-z0-9]+[a-z0-9]+)?[^a-z0-9]+")}`, "i");
  return (title) =>
    re.test(
      String(title || "")
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
    );
}

export const EU_FULLSTACK = "EU · Full stack";
export const EU_DATA = "EU · Data engineer";

export const DEFAULT_EU_ROUTING = {
  rules: [{ words: ["data engineer", "big data", "etl", "data platform", "analytics engineer"], profile: EU_DATA }],
  fallback: EU_FULLSTACK
};

const cleanWords = (words) =>
  [...new Set([].concat(words || []).flatMap((w) => String(w || "").split(",")).map((w) => w.replace(/\s+/g, " ").trim().toLowerCase()).filter(Boolean))];

export function normalizeRouting(input) {
  return {
    rules: [].concat(input?.rules || [])
      .map((r) => ({ words: cleanWords(r?.words), profile: String(r?.profile || "").trim() }))
      .filter((r) => r.words.length || r.profile),
    fallback: String(input?.fallback || "").trim() || null
  };
}

// The saved EU profile made from a template (a template cannot be saved under
// its own name, so a profile remembers which one it was loaded from). The
// first by name, when there are several.
function madeFrom(profiles, template) {
  return (
    Object.keys(profiles || {})
      .filter((name) => profiles[name]?.template === template && profiles[name]?.region === "EU")
      .sort((a, b) => a.localeCompare(b))[0] || null
  );
}

// A region's routing as stored, or — for EU, never edited, once a profile
// has been saved from each EU template — the default rules, pointing at
// those profiles.
export function routingFor(routing, region, profiles = null) {
  const stored = routing?.[region];
  if (stored) return normalizeRouting(stored);
  if (region === "EU") {
    const data = madeFrom(profiles, EU_DATA);
    const fullstack = madeFrom(profiles, EU_FULLSTACK);
    if (data && fullstack) {
      return {
        rules: DEFAULT_EU_ROUTING.rules.map((r) => ({ words: [...r.words], profile: data })),
        fallback: fullstack,
        defaults: true
      };
    }
  }
  return { rules: [], fallback: null };
}

export function validateRouting(region, routing, profiles) {
  const errors = [];
  const regionName = { US: "US", EU: "European" };
  const check = (name, where) => {
    if (!name) return;
    if (!Object.hasOwn(profiles, name)) {
      errors.push(`${where} names "${name}", which is not a saved profile`);
      return;
    }
    const other = profiles[name].region === "EU" ? "EU" : "US";
    if (other !== region) {
      errors.push(
        `${where} sends ${regionName[region]} jobs to "${name}", a ${regionName[other]} profile — ` +
          `a rule may only name profiles of its own region`
      );
    }
  };
  routing.rules.forEach((rule, i) => {
    if (!rule.words.length) errors.push(`rule ${i + 1} has no title words`);
    if (!rule.profile) errors.push(`rule ${i + 1} has no profile`);
    check(rule.profile, `rule ${i + 1}`);
  });
  check(routing.fallback, "the fallback");
  return errors;
}

// The profile a job goes to, and which rule sent it there.
export function routeTitle(title, routing) {
  for (let i = 0; i < routing.rules.length; i++) {
    const rule = routing.rules[i];
    if (rule.words.some((w) => titleMatcher(w)(title))) return { profile: rule.profile, rule: i + 1 };
  }
  return { profile: routing.fallback, rule: null };
}

// ---------------------------------------------------------------------------
// Run history
//
// What a finished run comes to, added up over its (step, title) pairs, and the
// one line a notification says about it: "Morning EU: 31 saved, 4 held, Hipo
// and eJobs blocked". A slot skipped or missed says when and why instead.
// ---------------------------------------------------------------------------

export const RUN_COUNTS = [
  "cards",
  "accepted",
  "duplicates",
  "notRemote",
  "notCountry",
  "generated",
  "regenerated",
  "saved",
  "held",
  "failed",
  "retries",
  "capped"
];

export function runTotals(entry) {
  const totals = Object.fromEntries(RUN_COUNTS.map((k) => [k, 0]));
  for (const pair of entry?.pairs || []) for (const k of RUN_COUNTS) totals[k] += Number(pair[k]) || 0;
  return totals;
}

// A run's applications by their latest outcome.
export function applicationTotals(entry) {
  const list = entry?.applications || [];
  const n = (outcome) => list.filter((a) => a.outcome === outcome).length;
  return {
    total: list.length,
    applied: n("confirmed"),
    needsYou: n("needs-you"),
    waiting: n("waiting-approval"),
    already: n("already-applied"),
    closed: n("closed")
  };
}

// "A", "A and B", "A, B and C".
export const listText = (items) =>
  items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

const hhmm = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

// `sourceName` turns a board's key into the name a person knows it by.
export function runSummary(entry, sourceName = (key) => key) {
  const name = entry?.planName || (entry?.kind === "attended" ? "Start" : "Run");
  if (entry?.outcome === "skipped" || entry?.outcome === "missed") {
    return `${name} ${entry.outcome}${entry.slot ? ` (${hhmm(entry.slot)})` : ""}: ${entry.reason}`;
  }
  const t = runTotals(entry);
  const parts = [`${t.saved} saved`, `${t.held} held`];
  const a = applicationTotals(entry);
  if (a.total) {
    parts.push(`${a.applied} applied`, `${a.needsYou} need you`);
    if (a.waiting) parts.push(`${a.waiting} waiting for approval`);
  }
  const blocked = [...new Set((entry?.pairs || []).filter((p) => p.blocked).map((p) => sourceName(p.source)))];
  if (blocked.length) parts.push(`${listText(blocked)} blocked`);
  const capped = [...new Set((entry?.capReached || []).map((c) => c.applicant))];
  if (capped.length) parts.push(`daily cap reached for ${listText(capped)}`);
  const applyCapped = [...new Set((entry?.applyCapReached || []).map((c) => c.applicant))];
  if (applyCapped.length) parts.push(`application cap reached for ${listText(applyCapped)}`);
  const head = !entry?.outcome || entry.outcome === "done" ? name : `${name} ${entry.outcome}`;
  return `${head}: ${parts.join(", ")}`;
}

// ---------------------------------------------------------------------------
// Where a posting applies
// ---------------------------------------------------------------------------

// Sites whose apply runs through them are never followed.
export const EXCLUDED_APPLY = /(^|\.)(linkedin\.com|indeed\.com|indeed\.[a-z]{2}|indeed\.co\.[a-z]{2}|indeed\.com\.[a-z]{2})$/i;

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase() || null;
  } catch {
    return null;
  }
}

// What the posting's Apply control said, as the history and the locator use
// it: { kind, host, url, email }. kind is "board" (applies on the posting's own
// site), "link" (out to another host), "email", "excluded" (LinkedIn or
// Indeed, never followed) or "unknown" (nothing found; the posting's host).
export function applyTarget(found, postingUrl) {
  const postingHost = hostOf(postingUrl);
  if (found?.kind === "email" && found.email) {
    return { kind: "email", host: "email", url: null, email: String(found.email) };
  }
  if (found?.kind === "link" && found.url) {
    const host = hostOf(found.url);
    if (host) {
      const kind = EXCLUDED_APPLY.test(host) ? "excluded" : host === postingHost ? "board" : "link";
      return { kind, host, url: found.url, email: null };
    }
  }
  if (found?.kind === "board") return { kind: "board", host: postingHost, url: found.url || postingUrl, email: null };
  // The posting needs the person first (sign in, unlock, phone): it applies
  // on the board, and the locator sends it to Needs you with this reason.
  if (found?.kind === "person") {
    const need = found.need === "signin" ? "signin" : "no-form";
    return { kind: "person", host: postingHost, url: postingUrl, email: null, need, reason: String(found.reason || "") };
  }
  return { kind: "unknown", host: postingHost, url: postingUrl, email: null };
}

// { host: n } summed over entries (or pairs), most first, as [[host, n]].
export function applyHostTotals(list) {
  const totals = {};
  for (const item of list || []) {
    for (const [host, n] of Object.entries(item?.applyHosts || {})) totals[host] = (totals[host] || 0) + n;
  }
  return Object.entries(totals).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
