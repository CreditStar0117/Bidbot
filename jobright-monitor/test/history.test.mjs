// Run history and notifications (tasks 6.1, 6.2, 6.4): every run's entry,
// with each step and title and its counts; entries sent to the collector, an
// entry the collector could not take sent after a later run; a plan's run
// closed with one line of notification that opens its entry when clicked.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  EXT, test, done, until, createChrome, createNetwork, loadWorker, quiet,
  fakeBoards, fakePostings, card, modelAnswer, openaiReturning, profile
} from "./harness.mjs";
import { runSummary } from "../automation.js";

// ---- 6.4 the one line --------------------------------------------------------------

const names = { hipo: "Hipo", ejobs: "eJobs", bestjobs: "BestJobs" };
const pair = (source, counts = {}) => ({ step: 1, source, title: "x", saved: 0, held: 0, ...counts });

await test("6.4 31 saved, 4 held, Hipo and eJobs blocked is one line", () => {
  const entry = {
    planName: "Morning EU",
    outcome: "done",
    pairs: [
      pair("bestjobs", { saved: 20, held: 3 }),
      pair("bestjobs", { saved: 11, held: 1 }),
      pair("hipo", { blocked: "bot check — Cloudflare" }),
      pair("ejobs", { blocked: "sign-in required — wall" }),
      pair("ejobs", { blocked: "sign-in required — wall" })
    ]
  };
  const line = runSummary(entry, (k) => names[k]);
  assert.equal(line, "Morning EU: 31 saved, 4 held, Hipo and eJobs blocked");
  assert.ok(!line.includes("\n"));
});

await test("6.4 a stop, a cap, a skip and a miss each say so", () => {
  assert.equal(
    runSummary({ planName: "P", outcome: "stopped", capReached: [{ applicant: "ana" }], pairs: [pair("hipo", { saved: 2 })] }),
    "P stopped: 2 saved, 0 held, daily cap reached for ana"
  );
  const nine = new Date(2026, 11, 14, 9, 0).getTime();
  assert.equal(runSummary({ planName: "P", outcome: "skipped", slot: nine, reason: "a run was active" }), "P skipped (09:00): a run was active");
  assert.equal(runSummary({ planName: "P", outcome: "missed", slot: nine, reason: "Chrome was closed" }), "P missed (09:00): Chrome was closed");
});

// ---- the worker -------------------------------------------------------------------

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
net.openai = openaiReturning(modelAnswer());
state.local.profile = { ...profile("EU"), apiKey: "sk-test" };
state.local.savedProfiles = { "EU full stack": profile("EU") };
const worker = await loadWorker(state);

// The collector's /api/runs, switchable off.
const received = [];
let backendUp = false;
net.backend["/api/runs"] = (body) => {
  if (!backendUp) return new TypeError("Failed to fetch");
  received.push(body.entry);
  return { status: 200, json: { ok: true, id: body.entry.id } };
};

let n = 0;
const cards = {};
fakeBoards(state, () => worker, {
  cards: (title) => cards[title] || [],
  blocked: (title) => (title === "walled" ? { kind: "signin", why: "a sign-in wall where the results should be" } : null)
});
fakePostings(state);

const { plan } = await worker.call({
  type: "SAVE_PLAN",
  plan: {
    name: "Morning EU",
    enabled: false,
    steps: [
      { source: "ejobs", titles: ["software engineer", "backend engineer"], profile: "EU full stack" },
      { source: "hipo", titles: ["walled"], profile: "EU full stack" }
    ]
  }
});

async function runPlan() {
  cards["software engineer"] = [card("ejobs", ++n, "Software Engineer"), card("ejobs", ++n, "Senior Software Engineer")];
  cards["backend engineer"] = [card("ejobs", ++n, "Backend Engineer")];
  const before = (await worker.call({ type: "GET_HISTORY" })).history.length;
  assert.equal((await worker.call({ type: "RUN_PLAN", id: plan.id })).ok, true);
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === before + 1, "the plan to end", 15000);
  await until(async () => state.notifications.length > 0 && state.local.runOutbox !== undefined, "the entry to be handled");
  return (await worker.call({ type: "GET_HISTORY" })).history[0];
}

let first;
await test("6.1 the entry lists every step and title with its counts, and the tokens", async () => {
  first = await runPlan();
  assert.equal(first.planName, "Morning EU");
  assert.equal(first.manual, true);
  assert.deepEqual(
    first.pairs.map((p) => [p.step, p.source, p.title]),
    [[1, "ejobs", "software engineer"], [1, "ejobs", "backend engineer"], [2, "hipo", "walled"]]
  );
  assert.deepEqual(first.pairs.map((p) => p.saved), [2, 1, 0]);
  assert.deepEqual(first.pairs.map((p) => p.cards), [2, 1, 0]);
  assert.match(first.pairs[2].blocked, /^sign-in required/);
  assert.equal(first.tokens.total, 450, "three answers of 150");
  assert.ok(first.startedAt <= first.endedAt);
});

await test("6.4 the run ends with one line of notification", async () => {
  const note = state.notifications.at(-1);
  assert.equal(note.id, `run:${first.id}`);
  assert.equal(note.type, "basic");
  assert.equal(note.title, "BidBot");
  assert.equal(note.message, "Morning EU: 3 saved, 0 held, Hipo blocked");
  assert.ok(note.iconUrl.endsWith("icons/bidbot-128.png"));
  assert.ok(fs.existsSync(path.join(EXT, "icons/bidbot-128.png")), "the icon is in the extension");
});

await test("6.4 clicking it opens the panel on that entry", async () => {
  for (const fn of state.listeners.notificationClicked) await fn(`run:${first.id}`);
  await until(() => state.sidePanelOpens.length === 1, "the side panel to open");
  assert.equal(state.session.showRun, first.id);
  assert.ok(state.broadcasts.some((b) => b.type === "SHOW_RUN" && b.id === first.id));
  const taken = await worker.call({ type: "GET_HISTORY", take: true });
  assert.equal(taken.focus, first.id);
  assert.equal((await worker.call({ type: "GET_HISTORY" })).focus, null, "handed over once");
});

await test("6.2 with the collector down the entry waits in the outbox", async () => {
  assert.equal(received.length, 0);
  assert.equal(state.local.runOutbox.length, 1);
  assert.equal((await worker.call({ type: "GET_HISTORY" })).unsent, 1);
});

await test("6.2 it arrives after the next run, oldest first", async () => {
  backendUp = true;
  const second = await runPlan();
  await until(() => received.length === 2, "both entries to arrive");
  assert.deepEqual(received.map((e) => e.id), [first.id, second.id]);
  assert.equal(received[0].pairs.length, 3, "sent whole");
  assert.deepEqual(state.local.runOutbox, []);
  assert.equal((await worker.call({ type: "GET_HISTORY" })).unsent, 0);
});

await test("6.2 a run started with Start is sent too, with no notification", async () => {
  const notes = state.notifications.length;
  cards["data engineer"] = [card("ejobs", ++n, "Data Engineer")];
  assert.equal((await worker.call({ type: "START", options: { source: "ejobs", searchTitle: "data engineer" } })).ok, true);
  await until(async () => {
    const { jobs = [] } = await chrome.storage.local.get("jobs");
    return jobs.find((j) => j.title === "Data Engineer")?.detail?.save;
  }, "the job to be saved");
  await worker.call({ type: "STOP" });
  await until(() => received.some((e) => e.kind === "attended"), "the attended entry");
  assert.equal(state.notifications.length, notes);
});

await test("6.4 a skipped slot is announced too", async () => {
  const before = state.notifications.length;
  await worker.call({ type: "SAVE_PLAN", plan: { ...plan, enabled: true, schedule: { days: [0, 1, 2, 3, 4, 5, 6], times: ["00:00"] } } });
  // Due now, while automation is paused.
  state.local.scheduleMarks = { [plan.id]: Date.now() - 25 * 60 * 60 * 1000 };
  state.local.automation = { ...(state.local.automation || {}), paused: true, graceMinutes: 24 * 60 };
  await worker.fireAlarm("plan-slot");
  await until(() => state.notifications.length > before, "the notification");
  assert.match(state.notifications.at(-1).message, /^Morning EU skipped \(00:00\): automation is paused$/);
});

done();
