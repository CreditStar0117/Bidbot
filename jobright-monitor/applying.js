// The application queue: a saved job, applied to (design decisions 8, 9 and
// 13–15).
//
// A saved, unheld job from a plan step with Apply on — or one sent by the Job
// bid pane's Apply — joins this queue. Jobs are applied to one at a time, in
// one tab of an unfocused window of their own, while the plan's later pairs go
// on collecting in the board's tab. Each job moves through stored states:
//
//   queued → opening → filling → ready → submitting →
//     confirmed | waiting-approval | needs-you | already-applied | closed
//
// The queue lives in chrome.storage.local, so it outlives the worker and the
// browser; the watchdog alarm picks it up again.
//
// The page is read and filled by content-apply-kit.js (APPLY_* messages),
// in whichever frame holds the form. Answers come from answers.js. Nothing
// here solves a challenge, creates an account or reads a code: those, and
// every question BidBot may not answer, go to the person under Needs you.
//
// Everything stateful is made by createApplier(), once per worker, so a
// worker that restarts starts from storage and nothing else.

import * as Answers from "./answers.js";
import { normalizeQuestion } from "./applicant.js";
import { EXCLUDED_APPLY, hostOf } from "./automation.js";

export const MODES = ["automatic", "supervised", "assist"];

// States a job is still being worked in, parked waiting for the person, and
// done with.
export const ACTIVE = ["queued", "opening", "filling", "ready", "submitting"];
export const PARKED = ["waiting-approval", "needs-you"];
export const DONE = ["confirmed", "already-applied", "closed", "skipped", "dismissed"];

// Design decision 17: until the final check, the never-twice guards and the
// receipts are in, every site runs supervised whatever its mode. They are in;
// the guard stays as the one switch that puts every site back to supervised.
export const SUPERVISED_ONLY = false;

export const DEFAULT_APPLY_CAP = 40;
export const SUBMIT_GAP_MS = 60 * 1000;
export const BREAKER_LIMIT = 3;
export const NEEDS_YOU_TABS = 5;
export const SIGNIN_POLL_MS = 10 * 1000;
export const SIGNIN_POLL_FOR_MS = 30 * 60 * 1000;
export const STALL_MS = 3 * 60 * 1000;
export const CONFIRM_WAIT_MS = 60 * 1000;
export const APPLY_ALARM = "apply-watchdog";
const MAX_STEPS = 15;
const MAX_FINISHED = 100;
const MAX_HELD = 200;
const MAX_GENERATED = 500;
const ASK_TIMEOUT_MS = 45 * 1000;

// Site adapters (task group 10): a site with one starts automatic; every
// other host is filled by the engine alone, in supervised mode. Each is put
// into the frames BidBot injects the kit into, and the manifest loads it on
// its hosts after the kit.
export const ADAPTERS = [
  {
    name: "greenhouse",
    hosts: ["job-boards.greenhouse.io", "boards.greenhouse.io", "job-boards.eu.greenhouse.io", "boards.eu.greenhouse.io"],
    file: "apply-greenhouse.js"
  },
  { name: "lever", hosts: ["jobs.lever.co", "jobs.eu.lever.co"], file: "apply-lever.js" },
  { name: "ashby", hosts: ["jobs.ashbyhq.com"], file: "apply-ashby.js" },
  { name: "workable", hosts: ["apply.workable.com"], file: "apply-workable.js" },
  { name: "teamtailor", hosts: ["teamtailor.com"], file: "apply-teamtailor.js" },
  { name: "recruitee", hosts: ["recruitee.com"], file: "apply-recruitee.js" }
];

export const adapterFor = (host) =>
  ADAPTERS.find((a) => a.hosts.some((h) => host === h || host?.endsWith(`.${h}`))) || null;

// The engine's own failures: what the breaker counts. A sign-in, a challenge
// or an unanswered question is the person's part and does not count.
export const ENGINE_FAILURES = new Set(["not-kept", "validation", "no-submit", "not-confirmed"]);

// Needs-you reasons a person can clear by doing something in the tab, after
// which the form is looked for again.
const SIGN_IN_KINDS = new Set(["signin", "account"]);

// ---------------------------------------------------------------------------
// Pure rules, tested on their own
// ---------------------------------------------------------------------------

// A site's mode: the person's (or the breaker's) choice, else automatic where
// an adapter exists and supervised where the engine works alone.
export function siteMode({ host, adapter, sites = {}, guard = SUPERVISED_ONLY }) {
  if (guard) return "supervised";
  const chosen = sites[host]?.mode;
  if (MODES.includes(chosen)) return chosen;
  return adapter ? "automatic" : "supervised";
}

// One outcome on a site, for the breaker: three engine failures in a row on
// an automatic site switch it to supervised. A confirmation clears the count;
// the person's part leaves it as it was.
export function breakerStep(site = {}, { kind, mode }) {
  const next = { ...site, failures: site.failures || 0 };
  if (kind === "confirmed") {
    next.failures = 0;
    return { site: next, tripped: false };
  }
  if (!ENGINE_FAILURES.has(kind)) return { site: next, tripped: false };
  next.failures++;
  if (mode === "automatic" && next.failures >= BREAKER_LIMIT) {
    next.mode = "supervised";
    next.by = "breaker";
    next.failures = 0;
    return { site: next, tripped: true };
  }
  return { site: next, tripped: false };
}

// The final check (design decision 13), on the last step before submit.
// Returns every check that failed; empty means submit.
//   fields: the job's filled fields, each { question, required, allowed, kept, value, kind }
export function finalCheck({ fields = [], validation = [], situation = null, held = false, applyStatus = "none", cap = null }) {
  const failed = [];
  for (const f of fields) {
    if (!f.required) continue;
    if (!f.allowed || f.value === null || f.value === undefined || f.value === "") {
      failed.push(`"${f.question}" has no answer BidBot may use`);
    } else if (f.kind === "checkbox" && f.value === false) {
      failed.push(`"${f.question}" must be ticked, and the profile does not allow it`);
    } else if (f.kept === false) {
      failed.push(`"${f.question}" was not kept by the page`);
    }
  }
  for (const v of validation) failed.push(`the form shows: ${v.text}`);
  if (situation?.kind === "challenge") failed.push(`a challenge is on the page: ${situation.reason}`);
  if (held) failed.push("the resume is held for review");
  if (applyStatus && applyStatus !== "none") failed.push(`the record is already marked ${applyStatus}`);
  if (cap?.reached) failed.push(`today's application cap of ${cap.cap} is reached`);
  return failed;
}

// The next local midnight: when a capped applicant's jobs may go on.
export function nextDay(ms = Date.now()) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

// The markup of the tailored resume, as text for a prompt.
export function htmlText(html) {
  return String(html || "")
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/li|\/h\d|\/div|\/tr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

// What a filled value reads as in a receipt.
export function shown(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "ticked" : "unticked";
  if (Array.isArray(value)) return value.map(shown).join(", ");
  if (typeof value === "object") {
    if (value.name) return value.name;
    if (value.full) return value.full;
    if (value.city) return [value.city, value.country].filter(Boolean).join(", ");
    if (value.text) return value.text;
    return JSON.stringify(value);
  }
  return String(value);
}

// The email drafted for a posting that takes applications by email.
export function emailDraft({ to, title, company, cover, name }) {
  const subject = `Application: ${title}${company ? ` — ${company}` : ""}`;
  const body =
    String(cover || "").trim() ||
    `Hello,\n\nPlease find attached my resume for the ${title} position${company ? ` at ${company}` : ""}.\n\nKind regards,\n${name || ""}`.trim();
  return { to, subject, body };
}

const usable = (scan) =>
  !!scan?.hasForm &&
  (scan.hasFile ||
    (scan.fields || []).some((f) => /first_name|full_name|last_name/.test(Answers.intentOf(f.question)?.intent || "")) &&
      (scan.fields || []).some((f) => f.kind === "email" || Answers.intentOf(f.question)?.intent === "email"));

const signature = (scan) =>
  [scan?.url || "", (scan?.fields || []).map((f) => `${f.kind}:${f.question}`).join("§"), JSON.stringify(scan?.steps || {})].join("|");

const fieldKey = (f) => `${normalizeQuestion(f.question)}|${f.kind}`;
const CHOICES = new Set(["select", "dropdown", "radio", "checkboxes"]);

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

// deps (from background.js):
//   apiBase, broadcast(msg), holdWorker() → release, notify(id, message),
//   applicationProfile(job) → { profile, details, preferences, answers } | null,
//   storeAnswer(profileName, question, answer),
//   generateAnswer(profile, { question, limit, description, tailored, master }, job) → { ok, text, error },
//   applyCap() → n, applicationsToday(applicant) → n, countApplication(applicant),
//   noteApplication(job, outcome, reason), noteApplyCap(job, cap),
//   pumpPlan(), log(…)
export function createApplier(deps) {
  const log = deps.log || ((...a) => console.log("[bidbot] apply:", ...a));
  const now = () => Date.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  let st = null; // { jobs, held, sites, lastSubmitAt, windowId, spareTabId, outbox }
  let saving = Promise.resolve();
  let working = null;
  let again = false;
  let current = null;
  let currentAbort = null;
  let opener = null; // the tab a new tab may be opened from while locating
  let adopted = null;
  let polling = null;

  async function load() {
    if (st) return st;
    const { applying } = await chrome.storage.local.get("applying");
    st = {
      jobs: [],
      held: [],
      sites: {},
      lastSubmitAt: 0,
      windowId: null,
      spareTabId: null,
      outbox: [],
      ...(applying || {})
    };
    return st;
  }

  function save() {
    saving = saving.then(() => chrome.storage.local.set({ applying: st })).catch(() => {});
    return saving;
  }

  const byId = (id) => st.jobs.find((j) => j.id === id) || st.held.find((j) => j.id === id) || null;

  const publicJob = (j) => {
    const { description, tailored, cover, ...rest } = j;
    return rest;
  };

  function tell(job) {
    deps.broadcast({ type: "APPLY_UPDATE", job: job ? publicJob(job) : null });
  }

  async function touch(job, patch = {}) {
    Object.assign(job, patch, { updatedAt: now() });
    await save();
    tell(job);
  }

  async function setState(job, state, patch = {}) {
    await touch(job, { state, ...patch });
  }

  // -------------------------------------------------------------------------
  // Joining the queue
  // -------------------------------------------------------------------------

  // A saved job. `detail` is the queue's own: its save carries the record id
  // and whether the record waits for review.
  async function enqueue(job, detail, { manual = false, applicant = "" } = {}) {
    await load();
    const recordId = detail?.save?.id;
    if (!recordId) return { ok: false, error: "the saved record has no id: it was saved before BidBot kept them" };
    const taken = [...st.jobs, ...st.held].find(
      (j) => j.recordId === recordId && !["dismissed", "skipped"].includes(j.state)
    );
    if (taken) return { ok: false, error: `this record is already on the queue (${taken.state})`, id: taken.id };

    const entry = {
      id: `a${now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      key: job.key || job.href,
      recordId,
      runId: manual ? null : job.runId ?? null,
      pair: manual ? null : job.pair ?? null,
      title: job.title || "",
      company: job.company || "",
      href: job.href,
      profileName: job.profileName || null,
      applicant,
      target: detail.apply || null,
      description: detail.descriptionText || "",
      tailored: htmlText(detail.resume?.html || ""),
      cover: String(detail.resume?.coverletter || ""),
      state: "queued",
      manual,
      queuedAt: now(),
      updatedAt: now(),
      fields: [],
      files: [],
      restarts: 0
    };

    if (detail.save.recordStatus === "pending" || detail.resume?.hold?.length) {
      entry.state = "held";
      entry.reason = "the record waits for review in the dashboard";
      st.held.push(entry);
      st.held = st.held.slice(-MAX_HELD);
      await save();
      tell(entry);
      await arm();
      return { ok: true, id: entry.id, held: true };
    }

    st.jobs.push(entry);
    await save();
    tell(entry);
    await arm();
    pump();
    return { ok: true, id: entry.id };
  }

  // A job of this plan's run still being worked: the plan waits for it. One
  // waiting for the next day, or parked for the person, does not hold it.
  async function owes(runId) {
    await load();
    return st.jobs.some((j) => j.runId === runId && ACTIVE.includes(j.state) && !j.capWait);
  }

  // -------------------------------------------------------------------------
  // Working the queue, one job at a time
  // -------------------------------------------------------------------------

  function nextJob() {
    const t = now();
    return st.jobs.find((j) => j.state === "queued" && !(j.waitUntil > t)) || null;
  }

  function pump() {
    if (working) {
      again = true;
      return working;
    }
    working = (async () => {
      await load();
      const release = deps.holdWorker();
      try {
        for (;;) {
          again = false;
          const job = nextJob();
          if (!job) {
            if (again) continue;
            break;
          }
          current = job;
          currentAbort = new AbortController();
          await runJob(job, currentAbort.signal);
          current = null;
          currentAbort = null;
          if (job.runId) deps.pumpPlan();
        }
      } catch (err) {
        log(`the queue stopped: ${err?.message || err}`);
      } finally {
        release();
        working = null;
        current = null;
        await arm();
      }
    })();
    return working;
  }

  // A message to the kit in one frame, given up after a while: a page that
  // hangs is not waited on for ever, and a stalled job can be taken back.
  function ask(tabId, message, frameId = 0, ms = ASK_TIMEOUT_MS, signal = currentAbort?.signal) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`the page did not answer ${message.type}`)), ms);
      const stop = () => {
        clearTimeout(timer);
        reject(new Error("stalled"));
      };
      if (signal?.aborted) return stop();
      signal?.addEventListener("abort", stop, { once: true });
      Promise.resolve(chrome.tabs.sendMessage(tabId, message, { frameId })).then(
        (reply) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", stop);
          if (!reply) reject(new Error(`no reply to ${message.type}`));
          else if (reply.ok === false) reject(new Error(reply.error || `${message.type} failed`));
          else resolve(reply);
        },
        (err) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", stop);
          reject(err);
        }
      );
    });
  }

  async function backendJson(pathname, init) {
    const res = await fetch(`${deps.apiBase}${pathname}`, {
      ...init,
      headers: init?.body ? { "Content-Type": "application/json" } : undefined,
      signal: AbortSignal.timeout(10000)
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { res, data };
  }

  // The record as the collector has it now: { record } | { gone } | { down }.
  async function recordOf(id) {
    try {
      const { res, data } = await backendJson(`/api/records/${id}`);
      if (res.status === 404) return { gone: true };
      if (!res.ok || !data?.record) return { down: true, error: `HTTP ${res.status}` };
      return { record: data.record };
    } catch (err) {
      return { down: true, error: err?.message || String(err) };
    }
  }

  // One of the record's files, as the kit takes it: { name, type, base64 }.
  async function fileOf(job, which, format, details) {
    try {
      const res = await fetch(`${deps.apiBase}/api/records/${job.recordId}/files/${which}.${format}`, {
        signal: AbortSignal.timeout(30000)
      });
      if (!res.ok) {
        let error = `HTTP ${res.status}`;
        try {
          error = (await res.json())?.error || error;
        } catch {
          /* not JSON */
        }
        return { ok: false, error: `the ${which === "cover" ? "cover letter" : "resume"} ${format} could not be fetched: ${error}` };
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const person = String(details?.name?.full || "").trim().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "");
      const label = which === "cover" ? "Cover_Letter" : "Resume";
      return {
        ok: true,
        file: {
          name: `${person ? `${person}_` : ""}${label}.${format}`,
          type: format === "pdf" ? "application/pdf" : Answers.DOCX_MIME,
          base64: btoa(bin)
        }
      };
    } catch (err) {
      return { ok: false, error: `the ${which} could not be fetched: ${err?.message || err}` };
    }
  }

  // ---- tabs and frames ----------------------------------------------------

  async function tabAlive(tabId) {
    if (typeof tabId !== "number") return false;
    try {
      await chrome.tabs.get(tabId);
      return true;
    } catch {
      return false;
    }
  }

  // A tab in the application window: the job's own, the spare one a finished
  // job left, a new one, or a new unfocused window.
  async function openTab(job, url) {
    if (await tabAlive(job.tabId)) {
      await chrome.tabs.update(job.tabId, { url, active: true });
      return job.tabId;
    }
    let tabId = null;
    if (st.spareTabId !== null && (await tabAlive(st.spareTabId))) {
      tabId = st.spareTabId;
      await chrome.tabs.update(tabId, { url, active: true });
    } else if (st.windowId !== null) {
      try {
        await chrome.windows.get(st.windowId);
        tabId = (await chrome.tabs.create({ windowId: st.windowId, url, active: true })).id;
      } catch {
        tabId = null;
      }
    }
    if (tabId === null) {
      const win = await chrome.windows.create({ url, focused: false, type: "normal" });
      st.windowId = win.id;
      tabId = win.tabs?.[0]?.id ?? (await chrome.tabs.query({ windowId: win.id }))[0]?.id;
    }
    st.spareTabId = null;
    job.tabId = tabId;
    await save();
    return tabId;
  }

  // Done with a job's tab: it becomes the spare, or is closed if one is kept.
  async function releaseTab(job) {
    const tabId = job.tabId;
    job.tabId = null;
    if (!(await tabAlive(tabId))) return;
    if (st.spareTabId === null || !(await tabAlive(st.spareTabId))) st.spareTabId = tabId;
    else await chrome.tabs.remove(tabId).catch(() => {});
  }

  // Loaded, and not still moving through redirects.
  async function settleTab(job, ms = 30000) {
    const end = now() + ms;
    let last = null;
    for (let i = 0; now() < end; i++) {
      let tab;
      try {
        tab = await chrome.tabs.get(job.tabId);
      } catch {
        throw new Error("the application tab was closed");
      }
      if (tab.status === "complete") {
        if (last === tab.url) return tab;
        last = tab.url;
        await sleep(400);
        continue;
      }
      last = null;
      await sleep(300);
    }
    throw new Error("the page did not finish loading");
  }

  async function mayRead(url) {
    try {
      return await chrome.permissions.contains({ origins: [`${new URL(url).origin}/*`] });
    } catch {
      return false;
    }
  }

  // The frames of a tab that carry the kit, putting it into those that may be
  // read and do not have it yet. Returns { frames, unreadable }.
  async function kitFrames(tabId) {
    let list = null;
    try {
      list = await chrome.webNavigation.getAllFrames({ tabId });
    } catch {
      list = null;
    }
    if (!list?.length) list = [{ frameId: 0, parentFrameId: -1, url: (await chrome.tabs.get(tabId)).url }];
    const frames = [];
    const unreadable = [];
    for (const f of list) {
      if (!/^https?:/i.test(f.url || "")) continue;
      const host = hostOf(f.url);
      if (EXCLUDED_APPLY.test(host || "")) continue;
      let ping = await ask(tabId, { type: "APPLY_PING" }, f.frameId, 3000).catch(() => null);
      if (!ping?.kit) {
        if (await mayRead(f.url)) {
          const adapter = adapterFor(host);
          try {
            await chrome.scripting.executeScript({
              target: { tabId, frameIds: [f.frameId] },
              files: ["pagecheck.js", "applylink.js", "content-apply-kit.js", ...(adapter ? [adapter.file] : [])]
            });
            ping = await ask(tabId, { type: "APPLY_PING" }, f.frameId, 3000).catch(() => null);
          } catch {
            ping = null;
          }
        } else if (f.frameId === 0 || f.parentFrameId === -1) {
          unreadable.push(host);
        }
      }
      if (ping?.kit) frames.push({ frameId: f.frameId, url: f.url });
    }
    return { frames, unreadable };
  }

  // The frame to work in: a page that is closed or already applied to, else
  // the frame with a usable form, else one with a situation.
  async function findForm(tabId) {
    const { frames, unreadable } = await kitFrames(tabId);
    const scans = [];
    for (const f of frames) {
      try {
        scans.push({ frameId: f.frameId, scan: await ask(tabId, { type: "APPLY_SCAN" }, f.frameId) });
      } catch (err) {
        if (err?.message === "stalled") throw err;
      }
    }
    const final = scans.find((s) => ["closed", "already-applied"].includes(s.scan.situation?.kind));
    if (final) return final;
    const form = scans.find((s) => !s.scan.situation && usable(s.scan));
    if (form) return form;
    const stopped = scans.find((s) => s.scan.situation);
    if (stopped) return stopped;
    return { none: true, unreadable };
  }

  // The frame holding the form's current step, once the form has been found:
  // a later step need not ask for a name or a file. The frame worked in
  // before comes first.
  async function findStep(tabId, preferFrameId = null) {
    const { frames, unreadable } = await kitFrames(tabId);
    const scans = [];
    for (const f of frames) {
      try {
        scans.push({ frameId: f.frameId, scan: await ask(tabId, { type: "APPLY_SCAN" }, f.frameId) });
      } catch (err) {
        if (err?.message === "stalled") throw err;
      }
    }
    const final = scans.find((s) => ["closed", "already-applied"].includes(s.scan.situation?.kind));
    if (final) return final;
    const live = (s) => !s.scan.situation && (s.scan.hasForm || s.scan.steps?.submit || s.scan.steps?.next || s.scan.steps?.review);
    const found =
      scans.find((s) => s.frameId === preferFrameId && live(s)) ||
      scans.find((s) => live(s) && usable(s.scan)) ||
      scans.find(live) ||
      scans.find((s) => s.scan.situation);
    return found || { none: true, unreadable };
  }

  // From the posting to the form (design decision 9): the form on the page
  // or in one of its frames; else through the Apply control — a link
  // followed, or the page's control pressed, adopting a tab it opens. Two
  // hops at most: a board's Apply often leads to the ATS's own posting, whose
  // Apply then opens the form (Lever's /apply, Recruitee's /c/new, a form
  // drawn over the posting).
  async function locate(job) {
    let found = null;
    for (let hop = 0; hop < 3; hop++) {
      const tab = await settleTab(job);
      const host = hostOf(tab.url);
      if (EXCLUDED_APPLY.test(host || "")) return { excluded: host };
      found = await findForm(job.tabId);
      if (!found.none) return found;
      if (hop === 2) break;

      // What the board said when the job was read, on the board's page only:
      // once there, the page in the tab is asked.
      const here = job.target?.kind === "link" && job.target.url === tab.url;
      const known = job.target?.kind && !["unknown", "none"].includes(job.target.kind) && !job.hopped && !here ? job.target : null;
      const target = known || (await ask(job.tabId, { type: "FIND_APPLY" }, 0, 5000).catch(() => null));
      job.hopped = true;
      if (!target || target.kind === "none") break;
      if (target.kind === "email") return { email: target.email };
      if (target.kind === "person") return { person: { need: target.need === "signin" ? "signin" : "no-form", reason: target.reason } };
      if (target.kind === "excluded") return { excluded: target.host };
      if (target.kind === "link" && target.url) {
        const to = hostOf(target.url);
        if (EXCLUDED_APPLY.test(to || "")) return { excluded: to };
        if (target.url === tab.url) break;
        await chrome.tabs.update(job.tabId, { url: target.url });
        continue;
      }
      if (target.kind === "board") {
        opener = job.tabId;
        adopted = null;
        await ask(job.tabId, { type: "PRESS_APPLY" }, 0, 8000).catch(() => null);
        for (let i = 0; i < 10 && adopted === null; i++) await sleep(200);
        opener = null;
        if (adopted !== null) {
          const old = job.tabId;
          job.tabId = adopted;
          adopted = null;
          await save();
          await chrome.tabs.remove(old).catch(() => {});
        }
        continue;
      }
      break;
    }
    return found || { none: true, unreadable: [] };
  }

  // ---- filling --------------------------------------------------------------

  async function generatedFor(job) {
    const { applyGenerated = {} } = await chrome.storage.local.get("applyGenerated");
    const prefix = `${job.recordId}|`;
    const out = {};
    for (const [k, v] of Object.entries(applyGenerated)) if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
    return out;
  }

  async function cacheGenerated(job, question, text) {
    const { applyGenerated = {} } = await chrome.storage.local.get("applyGenerated");
    applyGenerated[`${job.recordId}|${normalizeQuestion(question)}`] = text;
    const keys = Object.keys(applyGenerated);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_GENERATED))) delete applyGenerated[k];
    await chrome.storage.local.set({ applyGenerated });
  }

  async function answerOf(job, ctx, prof, field, at) {
    if (CHOICES.has(field.kind) && !field.options?.length) {
      const r = await ask(job.tabId, { type: "APPLY_OPTIONS", id: field.id }, at.frameId).catch(() => null);
      field.options = r?.options || [];
    }
    let a = Answers.answerField(field, ctx);
    if (a.generate) {
      const limit = field.maxLength || 1500;
      const res = await deps.generateAnswer(
        prof.profile,
        { question: field.question, limit, description: job.description, tailored: job.tailored, master: prof.profile.masterResume || "" },
        job
      );
      if (res?.ok && res.text) {
        const text = Answers.fitText(res.text, limit);
        await cacheGenerated(job, field.question, text);
        ctx.generated[normalizeQuestion(field.question)] = text;
        a = Answers.answerField(field, ctx);
      } else {
        a = { ...a, generate: false, why: `"${field.question}" could not be answered: ${res?.error || "no answer came back"}` };
      }
    }
    // An answer the person gave in Needs you is theirs in the receipt.
    if (a.source === "stored" && job.personAnswers?.[normalizeQuestion(field.question)]) a = { ...a, source: "person" };
    return a;
  }

  function noteField(job, step, field, answer, kept) {
    const entry = {
      step,
      question: field.question,
      kind: field.kind,
      required: !!field.required,
      answer: shown(answer?.value),
      value: answer?.value && typeof answer.value === "object" && answer.value.base64 ? answer.value.name : answer?.value ?? null,
      source: answer?.source || null,
      allowed: !!answer?.allowed,
      kept
    };
    const i = job.fields.findIndex((f) => fieldKey(f) === fieldKey(field));
    if (i === -1) job.fields.push(entry);
    else job.fields[i] = entry;
  }

  async function fillAll(job, at, plan) {
    if (!plan.length) return {};
    const reply = await ask(job.tabId, { type: "APPLY_FILL", fills: plan.map((p) => ({ id: p.field.id, value: p.value ?? p.answer.value })) }, at.frameId, 120000);
    const out = {};
    for (const r of reply.results || []) out[r.id] = r;
    return out;
  }

  // One step of the form: files first (a site that reads the resume fills
  // fields from it, and those are put right after), then every other field,
  // each read back, a value not kept filled once more, a validation message
  // answered by filling its field once more.
  async function fillStep(job, ctx, prof, at, step) {
    let scan = await ask(job.tabId, { type: "APPLY_SCAN" }, at.frameId);
    const sit = scan.situation || Answers.languageStop(scan);
    if (sit) return { situation: sit, scan };

    const unanswered = [];
    const files = [];
    for (const field of scan.fields.filter((f) => f.kind === "file")) {
      const a = Answers.answerField(field, ctx);
      if (!a.allowed || !a.value) {
        // One the person has put in themselves (a video recorded in the
        // tab before Continue) is answered.
        if (field.required && !field.value) unanswered.push({ question: field.question, kind: field.kind, options: [], why: a.why });
        continue;
      }
      const got = await fileOf(job, a.value.file, a.value.format, ctx.details);
      if (!got.ok) {
        if (field.required) return { need: { kind: "files", reason: got.error } };
        continue;
      }
      files.push({ field, answer: { ...a, value: got.file }, which: a.value.file });
    }
    if (files.length) {
      let results = await fillAll(job, at, files);
      const again = files.filter((p) => results[p.field.id]?.kept === false);
      if (again.length) results = { ...results, ...(await fillAll(job, at, again)) };
      for (const p of files) {
        noteField(job, step, p.field, p.answer, results[p.field.id]?.kept !== false);
        if (results[p.field.id]?.kept !== false && !job.files.some((f) => f.name === p.answer.value.name)) {
          job.files.push({ name: p.answer.value.name, type: p.answer.value.type, which: p.which });
        }
      }
      const lost = files.filter((p) => results[p.field.id]?.kept === false);
      if (lost.length) return { need: { kind: "not-kept", reason: `the page did not take ${lost.map((p) => p.answer.value.name).join(", ")}` }, engine: true };
      await sleep(800);
      scan = await ask(job.tabId, { type: "APPLY_SCAN" }, at.frameId);
    }

    const plan = [];
    for (const field of scan.fields) {
      if (field.kind === "file") continue;
      const a = await answerOf(job, ctx, prof, field, at);
      if (a.value === null || a.value === undefined || !a.allowed) {
        if (field.required) {
          unanswered.push({ question: field.question, kind: field.kind, options: (field.options || []).slice(0, 40), why: a.why });
          noteField(job, step, field, a, false);
        }
        continue;
      }
      plan.push({ field, answer: a });
    }

    let results = await fillAll(job, at, plan);
    const again = plan.filter((p) => results[p.field.id]?.kept === false);
    if (again.length) results = { ...results, ...(await fillAll(job, at, again)) };
    for (const p of plan) noteField(job, step, p.field, p.answer, results[p.field.id]?.kept !== false);
    await touch(job);

    const lost = plan.filter((p) => results[p.field.id]?.kept === false);
    if (lost.length) {
      return { need: { kind: "not-kept", reason: `the page did not keep ${lost.map((p) => `"${p.field.question}"`).join(", ")}` }, engine: true };
    }
    if (unanswered.length) {
      return {
        need: {
          kind: "question",
          reason: unanswered.map((u) => u.why || `no answer for "${u.question}"`).join("; "),
          questions: unanswered
        }
      };
    }

    let check = await ask(job.tabId, { type: "APPLY_CHECK" }, at.frameId);
    if (check.validation?.length) {
      const named = plan.filter((p) => check.validation.some((v) => v.field === p.field.id));
      if (named.length) {
        await fillAll(job, at, named);
        check = await ask(job.tabId, { type: "APPLY_CHECK" }, at.frameId);
      }
      if (check.validation?.length) {
        return { need: { kind: "validation", reason: check.validation.map((v) => v.text).join("; ") }, engine: true };
      }
    }
    return { scan: await ask(job.tabId, { type: "APPLY_SCAN" }, at.frameId) };
  }

  // Step by step to the one with Submit. Returns { at, scan } there, or null
  // once the job has gone where it goes.
  async function walk(job, ctx, prof, at) {
    let retried = false;
    for (let step = 0; step < MAX_STEPS; step++) {
      const r = await fillStep(job, ctx, prof, at, step);
      if (r.situation) {
        await onSituation(job, r.situation);
        return null;
      }
      if (r.need) {
        await needsYou(job, r.need, { engine: r.engine });
        return null;
      }
      const steps = r.scan.steps || {};
      if (steps.submit) return { at, scan: r.scan };
      const which = steps.review ? "review" : steps.next ? "next" : null;
      if (!which) {
        await needsYou(job, { kind: "no-submit", reason: "no Next, Review or Submit control on the form" }, { engine: true });
        return null;
      }
      const before = signature(r.scan);
      const pressed = await ask(job.tabId, { type: "APPLY_STEP", which }, at.frameId);
      if (!pressed.pressed) {
        await needsYou(job, { kind: "no-submit", reason: pressed.error || `the ${which} control could not be pressed` }, { engine: true });
        return null;
      }
      await touch(job);
      await settleTab(job);
      const moved = await findStep(job.tabId, at.frameId);
      if (moved.none) {
        await needsYou(job, { kind: "no-form", reason: `the form was gone after pressing ${steps[which].text}` });
        return null;
      }
      if (moved.scan.situation) {
        await onSituation(job, moved.scan.situation);
        return null;
      }
      at = { frameId: moved.frameId };
      job.frameId = moved.frameId;
      if (signature(moved.scan) === before) {
        if (retried) {
          const shownErrors = (moved.scan.validation || []).map((v) => v.text);
          await needsYou(
            job,
            { kind: "validation", reason: shownErrors.length ? shownErrors.join("; ") : `the form did not move on after ${steps[which].text}` },
            { engine: true }
          );
          return null;
        }
        retried = true;
        step--;
        continue;
      }
      retried = false;
    }
    await needsYou(job, { kind: "no-submit", reason: `no Submit after ${MAX_STEPS} steps` }, { engine: true });
    return null;
  }

  // ---- what a page says -----------------------------------------------------

  async function onSituation(job, sit) {
    if (sit.kind === "closed") return finish(job, "closed", sit.reason);
    if (sit.kind === "already-applied") return finish(job, "already-applied", sit.reason);
    return needsYou(job, { kind: sit.kind, reason: sit.reason });
  }

  // ---- the end of a job -------------------------------------------------------

  async function receipt(job, outcome, reason, extra = {}) {
    const body = {
      record_id: job.recordId,
      outcome,
      reason: reason || null,
      site: job.host || hostOf(job.url || job.href),
      adapter: job.adapter || null,
      url: job.url || job.href,
      mode: job.mode || null,
      submitted_by: extra.by || job.submittedBy || null,
      started_at: job.startedAt ? new Date(job.startedAt).toISOString() : null,
      submitted_at: job.submittedAt ? new Date(job.submittedAt).toISOString() : null,
      confirmed_at: extra.confirmedAt ? new Date(extra.confirmedAt).toISOString() : null,
      confirmation: extra.confirmation || null,
      fields: job.fields.map((f) => ({ question: f.question, answer: f.answer, source: f.source, required: f.required, kept: f.kept })),
      files: job.files,
      screenshot: extra.screenshot || null
    };
    st.outbox.push(body);
    st.outbox = st.outbox.slice(-50);
    await save();
    await sendOutbox();
  }

  async function sendOutbox() {
    while (st.outbox.length) {
      try {
        const { res, data } = await backendJson("/api/applications", { method: "POST", body: JSON.stringify(st.outbox[0]) });
        if (!res.ok && res.status !== 404) break;
        const sent = st.outbox.shift();
        const job = st.jobs.find((j) => j.recordId === sent.record_id);
        if (job && data?.application?.id) job.receiptId = data.application.id;
        await save();
      } catch {
        break;
      }
    }
  }

  async function breaker(job, kind) {
    const host = job.host;
    if (!host || !kind) return;
    const { site, tripped } = breakerStep(st.sites[host], { kind, mode: job.mode });
    st.sites[host] = site;
    await save();
    if (tripped) {
      deps.notify(
        `apply-site:${host}`,
        `${host} switched to supervised after ${BREAKER_LIMIT} failed applications in a row — the last: ${job.need?.reason || kind}. Switch it back in the Job bid pane.`
      );
      deps.broadcast({ type: "APPLY_SITES", sites: st.sites });
    }
  }

  // A job that is over: confirmed, applied to before, closed, skipped.
  async function finish(job, outcome, reason, extra = {}) {
    await setState(job, outcome, { reason: reason || null, finishedAt: now(), need: null });
    if (["confirmed", "already-applied", "closed"].includes(outcome)) await receipt(job, outcome, reason, extra);
    if (outcome === "confirmed") await breaker(job, "confirmed");
    if (outcome !== "skipped" && outcome !== "dismissed") await deps.noteApplication(job, outcome, reason);
    await releaseTab(job);
    // What only the job needed to be written for.
    job.description = "";
    job.tailored = "";
    job.cover = "";
    trimFinished();
    await save();
    tell(job);
  }

  function trimFinished() {
    const done = st.jobs.filter((j) => DONE.includes(j.state));
    if (done.length <= MAX_FINISHED) return;
    const drop = new Set(done.slice(0, done.length - MAX_FINISHED).map((j) => j.id));
    st.jobs = st.jobs.filter((j) => !drop.has(j.id));
  }

  // The person's part. The tab stays open, five at most.
  async function needsYou(job, need, { engine = false } = {}) {
    const first = job.state !== "needs-you";
    await setState(job, "needs-you", { need: { ...need, at: now() }, reason: need.reason });
    await keepTabs(job);
    if (engine) await breaker(job, need.kind);
    await receipt(job, need.kind === "not-confirmed" ? "not-confirmed" : "needs-you", `${need.kind}: ${need.reason}`);
    if (first) await deps.noteApplication(job, "needs-you", `${need.kind}: ${need.reason}`);
    if (SIGN_IN_KINDS.has(need.kind)) {
      deps.notify(`apply-signin:${job.id}`, `${job.host || "A site"} asks you to sign in to apply to ${job.title}. BidBot carries on once the form shows.`);
      startPolls();
    }
    tell(job);
  }

  async function keepTabs(job) {
    const open = st.jobs.filter((j) => j.state === "needs-you" && j.tabId !== null && j.tabId !== undefined);
    if (job.tabId !== null && job.tabId !== undefined && (await tabAlive(job.tabId))) {
      try {
        job.url = (await chrome.tabs.get(job.tabId)).url;
      } catch {
        /* gone */
      }
    }
    const extra = open.length - NEEDS_YOU_TABS;
    if (extra <= 0) return;
    const oldest = open.filter((j) => j.id !== job.id).sort((a, b) => (a.need?.at || 0) - (b.need?.at || 0)).slice(0, extra);
    for (const j of oldest) {
      const tabId = j.tabId;
      j.tabId = null;
      await chrome.tabs.remove(tabId).catch(() => {});
      tell(j);
    }
    await save();
  }

  async function waitApproval(job) {
    await setState(job, "waiting-approval", { reason: "filled — press Approve to submit" });
    await deps.noteApplication(job, "waiting-approval", null);
    tell(job);
  }

  // Into the held list: the record waits for review in the dashboard.
  async function hold(job, reason) {
    st.jobs = st.jobs.filter((j) => j.id !== job.id);
    job.state = "held";
    job.reason = reason;
    await releaseTab(job);
    st.held.push(job);
    await save();
    tell(job);
  }

  // Taken back once from the posting; the second time, Needs you.
  async function again1(job, why) {
    if (job.state === "submitting") {
      return needsYou(job, { kind: "not-confirmed", reason: `${why} after submit was pressed — not submitted again` }, { engine: true });
    }
    job.restarts = (job.restarts || 0) + 1;
    if (job.restarts > 1) return needsYou(job, { kind: "stuck", reason: `${why}, again after starting over from the posting` });
    await setState(job, "queued", { resume: false, hopped: false, reason: `${why} — starting again from the posting` });
  }

  // ---- one job ----------------------------------------------------------------

  async function runJob(job, signal) {
    try {
      job.waitUntil = null;
      job.capWait = false;
      await setState(job, "opening", { startedAt: job.startedAt || now() });

      // Never twice: the record is asked first.
      const rec = await recordOf(job.recordId);
      if (rec.down) {
        await setState(job, "queued", { waitUntil: now() + 60 * 1000, reason: `the collector did not answer (${rec.error}) — trying again in a minute` });
        return;
      }
      if (rec.gone) return finish(job, "skipped", "the record was deleted");
      if (rec.record.status === "rejected") return finish(job, "skipped", "the record was rejected in the dashboard");
      if (rec.record.status === "pending") return hold(job, "the record waits for review in the dashboard");
      if (rec.record.apply_status && rec.record.apply_status !== "none") {
        return finish(job, rec.record.apply_status === "applied" ? "already-applied" : "closed", `the record is already marked ${rec.record.apply_status}`);
      }

      const prof = await deps.applicationProfile(job);
      if (!prof) return needsYou(job, { kind: "profile", reason: `the profile "${job.profileName}" is no longer saved` });
      job.applicant = job.applicant || String(prof.profile.applicant || "").trim();

      // The applicant's daily cap: the job waits for tomorrow.
      const cap = await deps.applyCap();
      if (!job.approved && (await deps.applicationsToday(job.applicant)) >= cap) {
        await setState(job, "queued", { waitUntil: nextDay(now()), capWait: true, reason: `today's application cap of ${cap} is reached — waits for tomorrow` });
        await deps.noteApplyCap(job, cap);
        return;
      }

      if (!job.resume) {
        if (job.target?.kind === "excluded") return needsYou(job, { kind: "excluded", reason: `${job.target.host} is never applied through` });
        if (job.target?.kind === "email") return byEmail(job, job.target.email, prof);
      }

      let at;
      if (job.resume && (await tabAlive(job.tabId))) {
        // Where the person left it: the step it stopped on, else the form
        // looked for from the page.
        await settleTab(job);
        at = await findStep(job.tabId, job.frameId ?? null);
        if (at.none) at = await locate(job);
      } else {
        await openTab(job, job.resume && job.url ? job.url : job.href);
        at = await locate(job);
      }
      job.resume = false;
      if (signal.aborted) throw new Error("stalled");

      if (at.excluded) return needsYou(job, { kind: "excluded", reason: `${at.excluded} is never applied through` });
      if (at.email) return byEmail(job, at.email, prof);
      if (at.person) return needsYou(job, { kind: at.person.need, reason: at.person.reason || "the board needs you before there is a form" });
      if (at.none) {
        const blocked = at.unreadable?.[0];
        return needsYou(job, {
          kind: "no-form",
          reason: blocked
            ? `BidBot may not read ${blocked}: allow filling on other sites under Settings → Applying, then press Continue`
            : "no application form found"
        });
      }

      const tab = await chrome.tabs.get(job.tabId);
      job.url = tab.url;
      job.host = hostOf(at.scan.url || tab.url);
      job.adapter = at.scan.adapter || null;
      job.mode = siteMode({ host: job.host, adapter: job.adapter, sites: st.sites });
      if (at.scan.situation) return onSituation(job, at.scan.situation);

      await setState(job, "filling");
      const extra = Object.entries(job.personAnswers || {}).map(([key, v]) => ({ question: v.question, answer: v.answer, key }));
      const ctx = {
        details: prof.details,
        preferences: prof.preferences,
        answers: [...extra, ...prof.answers],
        facts: Answers.resumeFacts(prof.profile.masterResume || "", new Date(now())),
        mode: job.mode,
        region: prof.profile.region,
        now: new Date(now()),
        coverText: job.cover,
        generated: await generatedFor(job)
      };

      // Approved: the form was filled and checked; it is checked again and
      // submitted, with the person's say-so.
      if (job.approved) {
        const scan = await ask(job.tabId, { type: "APPLY_SCAN" }, at.frameId);
        if (!scan.steps?.submit) {
          return needsYou(job, { kind: "no-submit", reason: "the Submit control is no longer on the page" }, { engine: true });
        }
        return submit(job, { frameId: at.frameId }, scan, "person");
      }

      job.frameId = at.frameId;
      const walked = await walk(job, ctx, prof, at);
      if (!walked) return;
      await setState(job, "ready", { frameId: walked.at.frameId });

      const checks = await checksFor(job, walked.scan);
      if (checks.length) return needsYou(job, { kind: "check", reason: checks.join("; "), checks });
      if (job.mode === "assist") {
        return needsYou(job, { kind: "assist", reason: "filled — this site is in assist mode: submit it yourself, then press Mark applied" });
      }
      if (job.mode === "supervised") return waitApproval(job);
      return submit(job, walked.at, walked.scan, "bidbot");
    } catch (err) {
      const message = err?.message || String(err);
      if (signal.aborted || message === "stalled") return again1(job, "no progress for 3 minutes");
      if (/No tab with id|tab was closed|Receiving end does not exist|Frame with ID|did not finish loading/i.test(message)) {
        return again1(job, `the tab was lost (${message})`);
      }
      if (job.state === "submitting") return again1(job, message);
      return needsYou(job, { kind: "error", reason: message });
    }
  }

  async function checksFor(job, scan) {
    const rec = await recordOf(job.recordId);
    const cap = await deps.applyCap();
    const count = await deps.applicationsToday(job.applicant);
    return finalCheck({
      fields: job.fields,
      validation: scan.validation || [],
      situation: scan.situation,
      held: rec.record?.status === "pending",
      applyStatus: rec.down ? "unknown (the collector did not answer)" : rec.record?.apply_status || "none",
      cap: { cap, reached: count >= cap }
    });
  }

  async function byEmail(job, to, prof) {
    const draft = emailDraft({ to, title: job.title, company: job.company, cover: job.cover, name: prof?.details?.name?.full });
    const base = `${deps.apiBase}/api/records/${job.recordId}/files`;
    return needsYou(job, {
      kind: "email",
      reason: `apply by email to ${to}`,
      email: draft,
      files: [
        { name: "Resume (PDF)", url: `${base}/resume.pdf` },
        { name: "Resume (Word)", url: `${base}/resume.docx` },
        { name: "Cover letter (PDF)", url: `${base}/cover.pdf` }
      ]
    });
  }

  // ---- submitting -------------------------------------------------------------

  async function paceWait(job) {
    for (;;) {
      const wait = st.lastSubmitAt + SUBMIT_GAP_MS - now();
      if (wait <= 0) return;
      if (currentAbort?.signal.aborted) throw new Error("stalled");
      await touch(job, { reason: `waiting ${Math.ceil(wait / 1000)} s since the last submission` });
      await sleep(Math.min(wait, 1000));
    }
  }

  async function submit(job, at, scan, by) {
    await paceWait(job);
    const checks = await checksFor(job, await ask(job.tabId, { type: "APPLY_SCAN" }, at.frameId).catch(() => scan));
    if (checks.length) return needsYou(job, { kind: "check", reason: checks.join("; "), checks });

    // Written before the click: a worker that dies from here on never
    // presses submit again.
    st.lastSubmitAt = now();
    await setState(job, "submitting", { submittedAt: now(), submittedBy: by, reason: null });
    await deps.countApplication(job.applicant);

    let pressed;
    try {
      pressed = await ask(job.tabId, { type: "APPLY_STEP", which: "submit" }, at.frameId);
    } catch {
      pressed = { pressed: "unknown" };
    }
    if (pressed.pressed === false) {
      return needsYou(job, { kind: "no-submit", reason: pressed.error || "the Submit control could not be pressed" }, { engine: true });
    }
    return confirm(job, by);
  }

  // Waits for the site's confirmation, in any frame of the tab. Nothing is
  // pressed again, whatever happens.
  async function confirm(job, by) {
    const end = now() + CONFIRM_WAIT_MS;
    const pressedAt = now();
    while (now() < end) {
      await sleep(1000);
      const seen = await lookForConfirmation(job.tabId).catch(() => null);
      if (seen?.confirmation) return confirmed(job, seen.confirmation, by);
      // The site turned the submission away because an application is
      // already on file (Recruitee's "You've already applied for this job").
      if (seen?.situation?.kind === "already-applied") {
        return finish(job, "already-applied", `${seen.situation.reason} (said after submit was pressed)`);
      }
      if (seen?.situation?.kind === "challenge") {
        return needsYou(job, { kind: "challenge", reason: `${seen.situation.reason} after submit was pressed — complete it in the tab, then press Continue` });
      }
      if (seen?.validation?.length && now() - pressedAt > 5000) {
        return needsYou(job, { kind: "validation", reason: `after submit: ${seen.validation.map((v) => v.text).join("; ")} — not submitted again` }, { engine: true });
      }
    }
    return needsYou(job, { kind: "not-confirmed", reason: "no confirmation within 60 s of pressing submit — not submitted again" }, { engine: true });
  }

  async function lookForConfirmation(tabId) {
    if (!(await tabAlive(tabId))) return null;
    const tab = await chrome.tabs.get(tabId);
    if (tab.status !== "complete") return null;
    const { frames } = await kitFrames(tabId);
    let out = null;
    for (const f of frames) {
      const r = await ask(tabId, { type: "APPLY_CHECK" }, f.frameId, 5000, null).catch(() => null);
      if (!r) continue;
      if (r.confirmation) return r;
      out = out?.situation || out?.validation?.length ? out : r;
    }
    return out;
  }

  async function confirmed(job, confirmation, by) {
    let screenshot = null;
    try {
      const tab = await chrome.tabs.get(job.tabId);
      await chrome.tabs.update(job.tabId, { active: true });
      screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    } catch {
      screenshot = null;
    }
    job.submittedBy = by || job.submittedBy || "bidbot";
    return finish(job, "confirmed", confirmation, { confirmation, confirmedAt: now(), screenshot, by: job.submittedBy });
  }

  // ---- the person's buttons ----------------------------------------------------

  async function focusJob(job) {
    if (!(await tabAlive(job.tabId))) {
      if (!job.url && !job.href) return;
      await openTab(job, job.url || job.href);
    }
    const tab = await chrome.tabs.get(job.tabId);
    await chrome.tabs.update(job.tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  }

  // Continue: the job is taken up again in its tab, where the person left it.
  // An answer typed for a question is stored on the profile ("remember", the
  // default) or used for this job only. A job whose submit was pressed is
  // only checked for its confirmation, never submitted again.
  async function proceed(id, { answers = [], remember = true } = {}) {
    await load();
    const job = byId(id);
    if (!job || job.state !== "needs-you") return { ok: false, error: "that job is not waiting for you" };
    for (const a of answers) {
      const question = String(a?.question || "").trim();
      const answer = String(a?.answer ?? "").trim();
      if (!question || !answer) continue;
      job.personAnswers ??= {};
      job.personAnswers[normalizeQuestion(question)] = { question, answer };
      if (remember) await deps.storeAnswer(job.profileName, question, answer);
    }
    if (job.submittedAt) {
      const seen = await lookForConfirmation(job.tabId).catch(() => null);
      if (seen?.confirmation) {
        await confirmed(job, seen.confirmation, job.submittedBy);
        return { ok: true, state: job.state };
      }
      return { ok: false, error: "no confirmation shows in the tab; it was not submitted again — press Mark applied if it went through" };
    }
    await setState(job, "queued", { resume: true, need: null, reason: "continued" });
    pump();
    return { ok: true, state: job.state };
  }

  async function approve(id) {
    await load();
    const job = byId(id);
    if (!job || job.state !== "waiting-approval") return { ok: false, error: "that job is not waiting for approval" };
    await focusJob(job).catch(() => {});
    await setState(job, "queued", { approved: true, resume: true, reason: "approved" });
    pump();
    return { ok: true };
  }

  // The person says it went in: applied, by them.
  async function markApplied(id) {
    await load();
    const job = byId(id);
    if (!job || !PARKED.includes(job.state)) return { ok: false, error: "only a job waiting for you can be marked applied" };
    job.submittedBy = "person";
    await finish(job, "confirmed", "marked applied by you", { by: "person", confirmedAt: now() });
    if (job.runId) deps.pumpPlan();
    return { ok: true };
  }

  async function dismiss(id) {
    await load();
    const job = byId(id);
    if (!job) return { ok: false, error: "no such job" };
    if (job.state === "submitting") return { ok: false, error: "it is being submitted" };
    if (job === current) currentAbort?.abort();
    if (job.state === "held") {
      st.held = st.held.filter((j) => j.id !== id);
      st.jobs.push(job);
    }
    await finish(job, "dismissed", "dismissed by you");
    if (job.runId) deps.pumpPlan();
    return { ok: true };
  }

  async function setSiteMode(host, mode) {
    await load();
    host = String(host || "").toLowerCase().replace(/^www\./, "");
    if (!host) return { ok: false, error: "no site" };
    if (!MODES.includes(mode)) return { ok: false, error: `mode must be ${MODES.join(", ")}` };
    st.sites[host] = { ...(st.sites[host] || {}), mode, by: "person", failures: 0 };
    await save();
    deps.broadcast({ type: "APPLY_SITES", sites: st.sites });
    return { ok: true, sites: st.sites };
  }

  async function openJob(id) {
    await load();
    const job = byId(id);
    if (!job) return { ok: false, error: "no such job" };
    await focusJob(job);
    await save();
    return { ok: true };
  }

  async function snapshot() {
    await load();
    return {
      jobs: st.jobs.map(publicJob),
      held: st.held.map(publicJob),
      sites: st.sites,
      lastSubmitAt: st.lastSubmitAt,
      cap: await deps.applyCap(),
      guard: SUPERVISED_ONLY,
      adapters: ADAPTERS.map((a) => ({ name: a.name, hosts: a.hosts }))
    };
  }

  // ---- the watchdog -----------------------------------------------------------

  // After a sign-in or account step, the tab is looked at every 10 s for the
  // form, for up to 30 minutes; once it shows, the job carries on.
  function startPolls() {
    if (polling) return;
    const release = deps.holdWorker();
    polling = (async () => {
      try {
        for (;;) {
          await sleep(SIGNIN_POLL_MS);
          await load();
          const waiting = st.jobs.filter((j) => j.state === "needs-you" && SIGN_IN_KINDS.has(j.need?.kind) && now() - (j.need?.at || 0) < SIGNIN_POLL_FOR_MS);
          if (!waiting.length) break;
          for (const job of waiting) {
            if (!(await tabAlive(job.tabId))) continue;
            const found = await findForm(job.tabId).catch(() => null);
            if (found && !found.none && !found.scan.situation && usable(found.scan)) {
              await setState(job, "queued", { resume: true, need: null, reason: "signed in — carrying on" });
              pump();
            }
          }
        }
      } finally {
        release();
        polling = null;
      }
    })();
  }

  async function checkHeld() {
    for (const job of [...st.held]) {
      const rec = await recordOf(job.recordId);
      if (rec.down) return;
      if (rec.gone || rec.record.status === "rejected") {
        st.held = st.held.filter((j) => j.id !== job.id);
        continue;
      }
      if (rec.record.status === "pending") continue;
      st.held = st.held.filter((j) => j.id !== job.id);
      job.state = "queued";
      job.reason = "approved in the dashboard";
      job.updatedAt = now();
      st.jobs.push(job);
      tell(job);
    }
    await save();
  }

  // Each minute while anything is owed: the held list, receipts not yet
  // sent, a stalled job, sign-in polls, and the queue itself.
  async function tick() {
    await load();
    if (current && now() - current.updatedAt > STALL_MS) currentAbort?.abort();
    if (st.held.length) await checkHeld();
    if (st.outbox.length) await sendOutbox();
    if (st.jobs.some((j) => j.state === "needs-you" && SIGN_IN_KINDS.has(j.need?.kind) && now() - (j.need?.at || 0) < SIGNIN_POLL_FOR_MS)) startPolls();
    if (!working && nextJob()) pump();
    await arm();
  }

  async function arm() {
    if (!st) return;
    const owed =
      st.jobs.some((j) => ACTIVE.includes(j.state) || (j.state === "needs-you" && SIGN_IN_KINDS.has(j.need?.kind))) ||
      st.held.length ||
      st.outbox.length;
    if (owed) await chrome.alarms.create(APPLY_ALARM, { periodInMinutes: 1 });
    else await chrome.alarms.clear(APPLY_ALARM);
  }

  // What a new worker inherits. A job caught mid-fill starts again once from
  // the posting; one caught after its submit was pressed is never pressed
  // again — its tab is looked at for the confirmation, else Needs you.
  async function resume() {
    await load();
    for (const job of st.jobs) {
      if (job.state === "submitting") {
        const seen = await lookForConfirmation(job.tabId).catch(() => null);
        if (seen?.confirmation) await confirmed(job, seen.confirmation, job.submittedBy);
        else {
          await needsYou(
            job,
            { kind: "not-confirmed", reason: "BidBot restarted after submit was pressed and no confirmation shows — not submitted again" },
            { engine: true }
          );
        }
      } else if (["opening", "filling", "ready"].includes(job.state)) {
        await again1(job, "BidBot restarted while applying");
      }
    }
    await save();
    await arm();
    if (nextJob()) pump();
  }

  // A tab opened from the one being located is where the form went.
  chrome.tabs.onCreated?.addListener((tab) => {
    if (opener !== null && tab.openerTabId === opener) adopted = tab.id;
  });

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === APPLY_ALARM) tick();
  });

  return {
    enqueue,
    owes,
    pump,
    tick,
    resume,
    proceed,
    approve,
    markApplied,
    dismiss,
    setSiteMode,
    openJob,
    snapshot,
    get idle() {
      return !working;
    }
  };
}
