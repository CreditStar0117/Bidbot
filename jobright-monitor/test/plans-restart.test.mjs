// A plan outlives its worker (task 1.3), and Stop ends a plan (1.4).
import assert from "node:assert/strict";
import {
  test, done, until, createChrome, createNetwork, loadWorker, quiet,
  fakeBoards, fakePostings, card, modelAnswer, openaiReturning, profile
} from "./harness.mjs";

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
net.openai = openaiReturning(modelAnswer());
state.local.profile = { ...profile("EU"), apiKey: "sk-test" };
state.local.savedProfiles = { "EU full stack": profile("EU") };

let worker = await loadWorker(state);
let generation = 1; // which worker instance is alive

const cardsFor = {
  "step one": [card("hipo", 1, "Step One Engineer")],
  "step two": [card("hipo", 2, "Step Two Engineer")],
  "step three": [card("hipo", 3, "Step Three Engineer"), card("hipo", 4, "Step Three Engineer II")],
  "step four": [card("hipo", 5, "Step Four Engineer")]
};
const streams = fakeBoards(state, () => worker, { cards: (title) => cardsFor[title] });

// The first worker never gets an answer from posting 3: it is "taken" there.
const reads = fakePostings(state, {
  hold: (url) => (generation === 1 && url.endsWith("/posting/3") ? new Promise(() => {}) : null)
});

const step = (title) => ({ source: "hipo", titles: [title], profile: "EU full stack" });

await test("1.3 a worker restarted mid-step finishes that step, then the next, repeating none", async () => {
  const saved = await worker.call({
    type: "SAVE_PLAN",
    plan: { name: "Four steps", enabled: false, steps: [step("step one"), step("step two"), step("step three"), step("step four")] }
  });
  assert.equal(saved.ok, true, saved.error);
  assert.equal((await worker.call({ type: "RUN_PLAN", id: saved.plan.id })).ok, true);

  // Step three's first posting is being read when the worker is lost.
  await until(() => reads.some((u) => u.endsWith("/posting/3")), "step three to start reading", 10000);
  assert.equal(state.session.planRun.index, 2, "the plan is on step three");
  assert.equal(state.alarms.has("run-watchdog"), true, "the watchdog is armed");

  generation = 2;
  worker = await loadWorker(state); // a fresh worker, same storage
  await worker.fireAlarm("run-watchdog");

  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === 1, "the plan to end", 15000);

  assert.deepEqual(streams.map((s) => s.title), ["step one", "step two", "step three", "step four"], "no step ran twice");
  const read = (n) => reads.filter((u) => u.endsWith(`/posting/${n}`)).length;
  assert.equal(read(1), 1);
  assert.equal(read(2), 1);
  assert.equal(read(3), 2, "the read the old worker lost is done again by the new one");
  assert.equal(read(4), 1);
  assert.equal(read(5), 1);

  const saves = net.requests.filter((r) => r.url.endsWith("/save-data")).map((r) => r.body.job_url.split("/").pop());
  assert.deepEqual(saves.sort(), ["1", "2", "3", "4", "5"], "each job saved once");

  const { history } = await worker.call({ type: "GET_HISTORY" });
  assert.equal(history[0].outcome, "done");
  assert.equal(state.session.planRun, null, "nothing left running");
});

await test("1.4 Stop during step 2 of 5 leaves steps 3–5 unrun and the plan recorded as stopped", async () => {
  streams.length = 0;
  const slow = Array.from({ length: 5 }, (_, i) => card("hipo", 40 + i, `Stop Test Engineer ${i}`));
  cardsFor["s2"] = slow;
  for (const t of ["s1", "s3", "s4", "s5"]) cardsFor[t] = [card("hipo", 30 + t.charCodeAt(1), `${t} Engineer`)];

  const saved = await worker.call({
    type: "SAVE_PLAN",
    plan: { name: "Five steps", enabled: false, steps: ["s1", "s2", "s3", "s4", "s5"].map(step) }
  });
  assert.equal((await worker.call({ type: "RUN_PLAN", id: saved.plan.id })).ok, true);
  await until(() => reads.some((u) => u.endsWith("/posting/41")), "step two to be under way", 15000);

  const stopped = await worker.call({ type: "STOP" });
  assert.equal(stopped.ok, true);

  const { history } = await worker.call({ type: "GET_HISTORY" });
  const entry = history[0];
  assert.equal(entry.planName, "Five steps");
  assert.equal(entry.outcome, "stopped");
  assert.equal(entry.reason, "stopped by user");
  assert.deepEqual(streams.map((s) => s.title), ["s1", "s2"], "steps 3–5 never started");
  assert.equal(entry.pairs[2].startedAt, null);
  assert.equal(state.session.planRun, null);

  // And it stays stopped: the watchdog does not pick it back up.
  await worker.fireAlarm("run-watchdog");
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(streams.map((s) => s.title), ["s1", "s2"]);
});

await test("1.4 the pause switch blocks scheduled starts but not Run now", async () => {
  const r = await worker.call({ type: "SET_AUTOMATION", patch: { paused: true } });
  assert.equal(r.paused, true);
  assert.equal(r.nextStart, null, "no next start while paused");
  assert.equal(state.alarms.has("plan-slot"), false);
  const { plans } = await worker.call({ type: "LIST_PLANS" });
  cardsFor["step one"] = [card("hipo", 90, "Paused Run Engineer")];
  const run = await worker.call({ type: "RUN_PLAN", id: plans[0].id });
  assert.equal(run.ok, true, "Run now still runs while paused");
  await worker.call({ type: "STOP" });
});

done();
