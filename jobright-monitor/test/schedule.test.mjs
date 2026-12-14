// The schedule (task 2.1): slots from days and times, one alarm for the next,
// a busy slot skipped, a late slot run inside the grace window and recorded
// missed outside it. The clock is moved by an offset, so it still runs.
import assert from "node:assert/strict";
import * as Auto from "../automation.js";
import {
  test, done, until, createChrome, createNetwork, loadWorker, quiet,
  fakeBoards, fakePostings, card, modelAnswer, openaiReturning, profile
} from "./harness.mjs";

// ---- the rules, with no worker ---------------------------------------------

const at = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const weekdays = Auto.normalizePlan({ name: "p", steps: [], schedule: { days: [1, 2, 3, 4, 5], times: ["13:30", "8:30"] } });

await test("2.1 times are normalised and sorted; days are getDay() numbers", () => {
  assert.deepEqual(weekdays.schedule.times, ["08:30", "13:30"]);
  assert.deepEqual(weekdays.schedule.days, [1, 2, 3, 4, 5]);
});

await test("2.1 the next slot is the first after now, skipping days off", () => {
  // Friday 2026-12-11 14:00 → Monday 2026-12-14 08:30.
  assert.equal(Auto.nextSlotAfter(weekdays, at(2026, 12, 11, 14)), at(2026, 12, 14, 8, 30));
  assert.equal(Auto.nextSlotAfter(weekdays, at(2026, 12, 14, 8, 30)), at(2026, 12, 14, 13, 30), "strictly after");
});

await test("2.1 due slots: the latest inside the grace window runs, the rest are missed", () => {
  // Last dealt with Monday 08:00; now Monday 14:30 — 08:30 and 13:30 are due.
  const r = Auto.dueSlots(weekdays, at(2026, 12, 14, 8), at(2026, 12, 14, 14, 30), 120);
  assert.equal(r.run, at(2026, 12, 14, 13, 30));
  assert.deepEqual(r.missed, [at(2026, 12, 14, 8, 30)]);
  // Three hours late: nothing runs.
  const late = Auto.dueSlots(weekdays, at(2026, 12, 14, 9), at(2026, 12, 14, 16, 31), 120);
  assert.equal(late.run, null);
  assert.deepEqual(late.missed, [at(2026, 12, 14, 13, 30)]);
});

await test("2.1 a week closed is reported, not walked from the beginning of time", () => {
  const r = Auto.dueSlots(weekdays, 0, at(2026, 12, 14, 9), 120);
  assert.ok(r.missed.length <= 16, `${r.missed.length} slots`);
  assert.equal(r.run, at(2026, 12, 14, 8, 30));
});

await test("2.1 the next start across plans ignores disabled ones", () => {
  const off = { ...Auto.normalizePlan({ name: "off", steps: [], schedule: { days: [0, 1, 2, 3, 4, 5, 6], times: ["06:00"] } }), enabled: false };
  const next = Auto.nextStart([off, { ...weekdays, id: "w", name: "Weekdays" }], at(2026, 12, 14, 5));
  assert.equal(next.planName, "Weekdays");
  assert.equal(next.at, at(2026, 12, 14, 8, 30));
});

// ---- the worker, with a moved clock -----------------------------------------

quiet();
const realNow = Date.now.bind(Date);
let offset = 0;
Date.now = () => realNow() + offset;
const setClock = (ms) => {
  offset = ms - realNow();
};

const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
net.openai = openaiReturning(modelAnswer());
state.local.profile = { ...profile("EU"), apiKey: "sk-test" };
state.local.savedProfiles = { "EU full stack": profile("EU") };
let worker = await loadWorker(state);

let holdReads = false;
const release = [];
fakeBoards(state, () => worker, { cards: (title) => [card("devjob", title.length + Math.floor(Math.random() * 1e6), `${title} engineer`)] });
fakePostings(state, { hold: () => (holdReads ? new Promise((r) => release.push(r)) : null) });

const history = async () => (await worker.call({ type: "GET_HISTORY" })).history;

let planId;
await test("2.1 saving an enabled plan counts its schedule from now", async () => {
  setClock(at(2026, 12, 14, 8)); // Monday 08:00
  const r = await worker.call({
    type: "SAVE_PLAN",
    plan: { name: "Daily", enabled: true, steps: [{ source: "devjob", titles: ["data"], profile: "EU full stack" }], schedule: { days: [0, 1, 2, 3, 4, 5, 6], times: ["09:00"] } }
  });
  assert.equal(r.ok, true, r.error);
  planId = r.plan.id;
  assert.ok(Math.abs(state.local.scheduleMarks[planId] - at(2026, 12, 14, 8)) < 1000, "marked at now");
  const a = await worker.call({ type: "GET_AUTOMATION" });
  assert.equal(a.nextStart.at, at(2026, 12, 14, 9));
  assert.equal(a.nextStart.planName, "Daily");
});

await test("2.1 a slot one hour late still runs", async () => {
  setClock(at(2026, 12, 14, 10)); // 09:00 slot, an hour ago
  await worker.fireAlarm("plan-slot");
  await until(async () => (await history()).length === 1, "the plan to run");
  const [entry] = await history();
  assert.equal(entry.outcome, "done");
  assert.equal(entry.slot, at(2026, 12, 14, 9));
  assert.equal(entry.manual, false);
});

await test("2.1 a slot three hours late is recorded missed", async () => {
  setClock(at(2026, 12, 15, 12, 0, 1)); // Tuesday 12:00 — 09:00 is 3 h ago
  await worker.fireAlarm("plan-slot");
  await until(async () => (await history()).length === 2, "the missed entry");
  const [entry] = await history();
  assert.equal(entry.outcome, "missed");
  assert.equal(entry.slot, at(2026, 12, 15, 9));
  assert.match(entry.reason, /closed or asleep for more than 120 minutes/);
});

await test("2.1 a slot that arrives while a run is active is skipped and recorded", async () => {
  // A run started by hand is still reading postings at Wednesday 09:00.
  setClock(at(2026, 12, 16, 8, 55));
  holdReads = true;
  const run = await worker.call({ type: "RUN_PLAN", id: planId });
  assert.equal(run.ok, true, run.error);
  await until(() => release.length > 0, "the manual run to be reading");

  setClock(at(2026, 12, 16, 9, 1));
  await worker.fireAlarm("plan-slot");
  await until(async () => (await history()).some((e) => e.outcome === "skipped"), "the skipped entry");
  const skipped = (await history()).find((e) => e.outcome === "skipped");
  assert.equal(skipped.slot, at(2026, 12, 16, 9));
  assert.equal(skipped.reason, "a run was active");

  holdReads = false;
  release.forEach((r) => r());
  await until(async () => (await history()).filter((e) => e.outcome === "done").length === 2, "the manual run to end");
});

await test("2.1 the same slot is never dealt with twice", async () => {
  const before = (await history()).length;
  await worker.fireAlarm("plan-slot");
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await history()).length, before);
});

await test("2.1 a worker started after Chrome was closed finds the slots it missed", async () => {
  // Closed from Wednesday 09:01 to Friday 09:30: Thursday's slot is missed,
  // Friday's is half an hour late and runs. No alarm is fired: the worker's
  // own start checks the schedule (4.4).
  setClock(at(2026, 12, 18, 9, 30));
  worker = await loadWorker(state);
  await until(async () => (await history())[0].outcome === "done" && (await history())[0].slot === at(2026, 12, 18, 9), "Friday's run");
  const h = await history();
  assert.ok(h.some((e) => e.outcome === "missed" && e.slot === at(2026, 12, 17, 9)), "Thursday recorded missed");
});

// ---- 4.4 the schedule switched on ----------------------------------------------

const alarm = () => state.alarms.get("plan-slot");

await test("4.4 saving an enabled plan sets the alarm for the next slot", async () => {
  setClock(at(2026, 12, 21, 7)); // Monday 07:00; Daily's next is 09:00
  state.alarms.delete("plan-slot");
  const r = await worker.call({
    type: "SAVE_PLAN",
    plan: { name: "Early", enabled: true, steps: [{ source: "devjob", titles: ["early"], profile: "EU full stack" }], schedule: { days: [1], times: ["07:30"] } }
  });
  assert.equal(r.ok, true, r.error);
  assert.ok(alarm(), "an alarm is set");
  assert.equal(alarm().when, at(2026, 12, 21, 7, 30), "the earliest slot of any enabled plan");
});

await test("4.4 a slot during a pause is skipped at its time, and not run once the pause is lifted", async () => {
  await worker.call({ type: "SET_AUTOMATION", patch: { paused: true } });
  assert.equal((await worker.call({ type: "GET_AUTOMATION" })).nextStart, null, "no next start is shown");
  assert.equal(alarm()?.when, at(2026, 12, 21, 7, 30), "the alarm stays, to record the slot");
  setClock(at(2026, 12, 21, 7, 31));
  await worker.fireAlarm("plan-slot");
  await until(async () => (await history())[0].slot === at(2026, 12, 21, 7, 30), "the skipped entry");
  const [entry] = await history();
  assert.equal(entry.outcome, "skipped");
  assert.equal(entry.reason, "automation is paused");
  assert.equal(alarm()?.when, at(2026, 12, 21, 9), "armed for Daily's 09:00");

  await worker.call({ type: "SET_AUTOMATION", patch: { paused: false } });
  setClock(at(2026, 12, 21, 7, 40));
  const before = (await history()).length;
  worker = await loadWorker(state); // a worker start checks the schedule
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await history()).length, before, "the 07:30 slot is not run late");
});

await test("4.4 with every plan disabled no alarm is left", async () => {
  const { plans } = await worker.call({ type: "LIST_PLANS" });
  for (const p of plans) {
    const r = await worker.call({ type: "SAVE_PLAN", plan: { ...p, enabled: false } });
    assert.equal(r.ok, true, r.error);
  }
  assert.equal(alarm(), undefined);
});

await test("4.4 a fresh worker arms the alarm on its own start", async () => {
  const { plans } = await worker.call({ type: "LIST_PLANS" });
  const early = plans.find((p) => p.name === "Early");
  await worker.call({ type: "SAVE_PLAN", plan: { ...early, enabled: true } });
  state.alarms.clear(); // as if Chrome had been restarted without its alarms
  worker = await loadWorker(state);
  await until(() => alarm(), "the alarm");
  assert.equal(alarm().when, at(2026, 12, 28, 7, 30), "next Monday's: today's 07:30 has passed");
});

done();
