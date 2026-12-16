// Bid plans in the real worker: saving and checking them (task 1.1), running
// them as (step, title) pairs (1.2), surviving a worker restart (1.3), and
// Stop (1.4).
import assert from "node:assert/strict";
import {
  test, done, until, sleep, createChrome, createNetwork, loadWorker, quiet,
  fakeBoards, fakePostings, card, modelAnswer, openaiReturning, profile
} from "./harness.mjs";

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
net.openai = openaiReturning(modelAnswer());

state.local.profile = { ...profile("EU"), apiKey: "sk-test" };
state.local.savedProfiles = {
  "EU full stack": profile("EU"),
  "EU data": profile("EU", { applicant: "ana-data" }),
  "US · Data": profile("US")
};

let worker = await loadWorker(state);

const plan = (steps, extra = {}) => ({ name: "Morning EU", enabled: false, steps, ...extra });

// ---- 1.1 saving and checking ------------------------------------------------

await test("1.1 a valid plan is saved and listed back unchanged", async () => {
  const saved = await worker.call({
    type: "SAVE_PLAN",
    plan: plan([{ source: "ejobs", titles: ["software engineer", " backend engineer "], profile: "EU full stack", cap: 20 }])
  });
  assert.equal(saved.ok, true, saved.error);
  const listed = await worker.call({ type: "LIST_PLANS" });
  assert.equal(listed.plans.length, 1);
  assert.deepEqual(listed.plans[0], saved.plan);
  assert.deepEqual(listed.plans[0].steps[0].titles, ["software engineer", "backend engineer"]);
  assert.equal(listed.plans[0].steps[0].apply, true, "Apply is on for a new step");
  await worker.call({ type: "DELETE_PLAN", id: saved.plan.id });
});

await test("1.1 a board with no content script is refused, naming the step", async () => {
  const r = await worker.call({
    type: "SAVE_PLAN",
    plan: plan([
      { source: "ejobs", titles: ["x"], profile: "EU full stack" },
      { source: "linkedin", titles: ["x"], profile: "EU full stack" }
    ])
  });
  assert.equal(r.ok, false);
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].step, 2);
  assert.match(r.errors[0].message, /^Step 2: "linkedin" is not a board/);
});

await test("1.1 a missing profile is refused, naming the step", async () => {
  const r = await worker.call({ type: "SAVE_PLAN", plan: plan([{ source: "hipo", titles: ["x"], profile: "Nobody" }]) });
  assert.equal(r.ok, false);
  assert.match(r.error, /Step 1 \(Hipo\): its profile names "Nobody", which is not a saved profile/);
});

await test("1.1 a region mismatch is refused, naming step, board region and profile region", async () => {
  const r = await worker.call({
    type: "SAVE_PLAN",
    plan: plan([
      { source: "ejobs", titles: ["x"], profile: "EU full stack" },
      { source: "dice", titles: ["x"], profile: "EU full stack" }
    ])
  });
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].step, 2);
  assert.match(r.errors[0].message, /Step 2 \(Dice\): Dice is a US board, but its profile "EU full stack" bids on European jobs/);
});

await test("1.1 Glassdoor takes a profile of either market", async () => {
  for (const profile of ["EU full stack", "US · Data"]) {
    const r = await worker.call({
      type: "SAVE_PLAN",
      plan: plan([{ source: "glassdoor", titles: ["x"], profile }])
    });
    assert.equal(r.ok, true, `${profile}: ${r.error}`);
  }
});

await test("1.1 Glassdoor cannot route by title, since the rules are per market", async () => {
  const r = await worker.call({ type: "SAVE_PLAN", plan: plan([{ source: "glassdoor", titles: ["x"], route: true }]) });
  assert.equal(r.ok, false);
  assert.match(
    r.error,
    /Glassdoor bids on US and European jobs, so route by title cannot tell which rules to use — pick a saved profile/
  );
});

await test("1.1 route by title is checked against every profile routing can choose", async () => {
  state.local.automation = { routing: { EU: { rules: [{ words: ["data engineer"], profile: "US · Data" }], fallback: "EU full stack" } } };
  const r = await worker.call({ type: "SAVE_PLAN", plan: plan([{ source: "bestjobs", titles: ["x"], route: true }]) });
  assert.equal(r.ok, false);
  assert.match(r.error, /routing rule "data engineer" "US · Data" bids on US jobs/);
  delete state.local.automation;
});

await test("1.1 a step needs a title on a searchable board, and a cap within 1–50", async () => {
  const r = await worker.call({
    type: "SAVE_PLAN",
    plan: plan([{ source: "ejobs", titles: [], profile: "EU full stack", cap: 80 }])
  });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /at least one title/.test(e.message)), r.error);
  assert.ok(r.errors.some((e) => /cap must be between 1 and 50/.test(e.message)), r.error);
});

// ---- 1.2 running as pairs ------------------------------------------------------

const boardCards = {
  "software engineer": [card("ejobs", 1, "Software Engineer"), card("ejobs", 2, "Senior Full Stack Software Engineer")],
  "frontend engineer": [card("ejobs", 3, "Frontend Engineer")],
  "backend engineer": [card("ejobs", 4, "Backend Engineer")],
  // Met again under a second title: read once.
  "full stack engineer": [card("ejobs", 2, "Senior Full Stack Software Engineer"), card("ejobs", 5, "Full Stack Engineer")]
};
const streams = fakeBoards(state, () => worker, { cards: (title) => boardCards[title] });
const reads = fakePostings(state);
const readAt = new Map();
const firstStreamAt = [];

await test("1.2 four titles run in order, each after the last one's queue is empty", async () => {
  const saved = await worker.call({
    type: "SAVE_PLAN",
    plan: plan([
      {
        source: "ejobs",
        titles: ["software engineer", "frontend engineer", "backend engineer", "full stack engineer"],
        profile: "EU full stack"
      }
    ])
  });
  assert.equal(saved.ok, true, saved.error);

  const started = await worker.call({ type: "RUN_PLAN", id: saved.plan.id });
  assert.equal(started.ok, true, started.error);
  assert.equal(started.pairs, 4);

  // Record when each stream starts and when each posting is read.
  const watch = setInterval(() => {
    streams.forEach((s, i) => (firstStreamAt[i] ??= Date.now()));
    reads.forEach((u) => (readAt.get(u) ?? readAt.set(u, Date.now())));
  }, 2);

  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === 1, "the plan to end", 20000);
  clearInterval(watch);

  assert.deepEqual(streams.map((s) => s.title), ["software engineer", "frontend engineer", "backend engineer", "full stack engineer"]);
  // Posting 1 and 2 (title 1) were read before title 2's stream began, and so on.
  assert.ok(readAt.get("https://ejobs.example/posting/2") <= firstStreamAt[1], "title 1's queue drained first");
  assert.ok(readAt.get("https://ejobs.example/posting/4") <= firstStreamAt[3], "title 3's queue drained first");
});

await test("1.2 a card found under two titles is visited and generated once", async () => {
  assert.equal(reads.filter((u) => u.endsWith("/posting/2")).length, 1);
  assert.deepEqual([...new Set(reads)].length, reads.length, "no posting read twice");
  assert.equal(net.openaiCalls, 5, "five distinct jobs, five generations");
});

await test("1.2 the history entry has every pair with its counts and profile", async () => {
  const { history } = await worker.call({ type: "GET_HISTORY" });
  const entry = history[0];
  assert.equal(entry.outcome, "done");
  assert.equal(entry.manual, true);
  assert.equal(entry.pairs.length, 4);
  assert.deepEqual(entry.pairs.map((p) => p.saved), [2, 1, 1, 1]);
  assert.equal(entry.pairs[3].cards, 2, "both cards of title 4 were read from the board");
  assert.equal(entry.pairs[3].accepted, 1, "only the new one was kept");
  assert.equal(entry.pairs[0].profiles["EU full stack"], 2);
});

await test("1.2 jobs are saved under the step's profile, not the active one", async () => {
  state.local.profile = { ...profile("US"), apiKey: "sk-test" }; // a different active profile
  const saved = await worker.call({
    type: "SAVE_PLAN",
    plan: plan([{ source: "ejobs", titles: ["backend engineer"], profile: "EU data" }], { name: "Data" })
  });
  // The posting is already held by the collector from the first plan? No —
  // the collector here is fake and says "not exist", so the worker's own
  // `checked` set is what stops a re-read. A fresh card proves the profile.
  boardCards["backend engineer"] = [card("ejobs", 9, "Backend Engineer II")];
  net.requests.length = 0;
  const started = await worker.call({ type: "RUN_PLAN", id: saved.plan.id });
  assert.equal(started.ok, true, started.error);
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === 2, "the second plan to end", 10000);
  const save = net.requests.find((r) => r.url.endsWith("/save-data"));
  assert.equal(save.body.profile, "ana-data");
  assert.equal(save.body.user, "Romania");
  const check = net.requests.find((r) => r.url.endsWith("/get-item"));
  assert.equal(check.body.profile, "ana-data", "the duplicate check is scoped to the step's applicant");
});

await test("1.2 Run now is refused while a plan runs: one run at a time", async () => {
  boardCards["software engineer"] = Array.from({ length: 3 }, (_, i) => card("ejobs", 20 + i, `Software Engineer ${i}`));
  const { plans } = await worker.call({ type: "LIST_PLANS" });
  const a = await worker.call({ type: "RUN_PLAN", id: plans[0].id });
  assert.equal(a.ok, true, a.error);
  const b = await worker.call({ type: "RUN_PLAN", id: plans[1].id });
  assert.equal(b.ok, false);
  assert.equal(b.busy, true);
  assert.match(b.error, /is running — one run at a time/);
  const start = await worker.call({ type: "START", options: { source: "ejobs", searchTitle: "x" } });
  assert.equal(start.ok, false);
  assert.match(start.error, /is running — Stop it first/);
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === 3, "that plan to end", 20000);
});

done();
