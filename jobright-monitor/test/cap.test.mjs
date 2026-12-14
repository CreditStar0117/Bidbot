// The daily resume cap and token use (task 4.3): an applicant's 151st resume
// of a local day is not written and the rest of the plan only collects; the
// count starts again at local midnight; OpenAI's usage adds up per run, per
// pair and per day.
import assert from "node:assert/strict";
import {
  test, done, until, createChrome, createNetwork, loadWorker, quiet,
  fakeBoards, fakePostings, card, modelAnswer, openaiReturning, profile
} from "./harness.mjs";

// A clock that can be moved: the cap is per local day.
const realNow = Date.now.bind(Date);
let offset = 0;
Date.now = () => realNow() + offset;
const setClock = (ms) => {
  offset = ms - realNow();
};
const localDay = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
net.openai = openaiReturning(modelAnswer(), { prompt_tokens: 1000, completion_tokens: 400, total_tokens: 1400 });

state.local.profile = { ...profile("EU"), apiKey: "sk-test" };
state.local.savedProfiles = {
  "EU full stack": profile("EU"), // applicant "ana"
  "EU data": profile("EU", { applicant: "ana-data" })
};

const worker = await loadWorker(state);

let n = 0;
const boardCards = {};
const cards = (title, count) => (boardCards[title] = Array.from({ length: count }, () => card("ejobs", ++n, `${title} ${n}`)));
fakeBoards(state, () => worker, { cards: (title) => boardCards[title] || [] });
fakePostings(state);

const evening = new Date(2026, 11, 14, 21, 0).getTime(); // Monday 21:00 local
setClock(evening);
const today = localDay(evening);

async function runPlan(steps, name = "Cap") {
  const saved = await worker.call({ type: "SAVE_PLAN", plan: { name, enabled: false, steps } });
  assert.equal(saved.ok, true, saved.error);
  const before = (await worker.call({ type: "GET_HISTORY" })).history.length;
  net.requests.length = 0;
  assert.equal((await worker.call({ type: "RUN_PLAN", id: saved.plan.id })).ok, true);
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === before + 1, "the plan to end", 15000);
  return (await worker.call({ type: "GET_HISTORY" })).history[0];
}
const openaiCalls = () => net.requests.filter((r) => r.url.startsWith("https://api.openai.com/")).length;
const saves = () => net.requests.filter((r) => r.url.endsWith("/save-data")).length;

let entry;

await test("4.3 the 150th resume is written in step 2; the rest of step 2 and all of step 3 only collect", async () => {
  // 148 already written today for ana.
  state.local.usageDays = { [today]: { resumes: { ana: 148 }, tokens: { prompt: 0, completion: 0, total: 0 } } };
  cards("one", 1);
  cards("two", 3);
  cards("three", 2);
  entry = await runPlan([
    { source: "ejobs", titles: ["one"], profile: "EU full stack" },
    { source: "ejobs", titles: ["two"], profile: "EU full stack" },
    { source: "ejobs", titles: ["three"], profile: "EU full stack" }
  ]);
  assert.equal(openaiCalls(), 2, "the 149th and 150th, nothing after");
  assert.equal(saves(), 2);
  assert.deepEqual(entry.pairs.map((p) => p.generated), [1, 1, 0]);
  assert.deepEqual(entry.pairs.map((p) => p.capped), [0, 2, 2]);
  assert.deepEqual(entry.pairs.map((p) => p.accepted), [1, 3, 2], "every job was still collected");
  assert.deepEqual(entry.pairs.map((p) => p.failed), [0, 0, 0], "held back by the cap is not a failure");
  assert.equal(entry.capReached.length, 1);
  assert.equal(entry.capReached[0].applicant, "ana");
  assert.equal(entry.capReached[0].cap, 150);
  assert.equal(entry.capReached[0].pair, 1, "reached during step 2");
  assert.equal(state.local.usageDays[today].resumes.ana, 150);
});

await test("4.3 a capped job is recorded as not written because of the cap, and its company is not held", async () => {
  const { jobs } = await chrome.storage.local.get("jobs");
  const capped = jobs.filter((j) => j.detail?.resume?.capped);
  assert.equal(capped.length, 4);
  for (const j of capped) {
    assert.match(j.detail.resume.error, /^ana has reached today's cap of 150 resumes — not written; a later run picks this job up$/);
    assert.equal(j.claim, null);
    assert.equal(j.detail.save, undefined, "nothing sent");
  }
});

await test("4.3 tokens add up per pair, per run and per day", async () => {
  assert.deepEqual(entry.pairs.map((p) => p.tokens.total), [1400, 1400, 0]);
  assert.deepEqual(entry.tokens, { prompt: 2000, completion: 800, total: 2800 });
  assert.deepEqual(state.local.usageDays[today].tokens, { prompt: 2000, completion: 800, total: 2800 });
});

await test("4.3 the cap is per applicant: another applicant still gets resumes", async () => {
  cards("data", 1);
  const e = await runPlan([{ source: "ejobs", titles: ["data"], profile: "EU data" }], "Data");
  assert.equal(e.pairs[0].generated, 1);
  assert.equal(e.pairs[0].capped, 0);
  assert.equal(state.local.usageDays[today].resumes["ana-data"], 1);
  assert.equal(state.local.usageDays[today].tokens.total, 4200, "the day's tokens keep adding up");
});

await test("4.3 Manual mode at the cap writes nothing and says why", async () => {
  net.requests.length = 0;
  const r = await worker.call({
    type: "GENERATE_MANUAL",
    job: { company: "Typed Co", title: "Engineer", url: "https://typed.example/1", description: "Build things. Remote." }
  });
  assert.equal(r.ok, true);
  assert.equal(r.resume.capped, true);
  assert.match(r.resume.error, /raise the cap under Settings → Automation/);
  assert.equal(openaiCalls(), 0);
});

await test("4.3 the count starts again at local midnight", async () => {
  setClock(new Date(2026, 11, 15, 0, 1).getTime()); // Tuesday 00:01
  cards("morning", 1);
  const e = await runPlan([{ source: "ejobs", titles: ["morning"], profile: "EU full stack" }], "Morning");
  assert.equal(e.pairs[0].generated, 1);
  assert.equal(e.capReached.length, 0);
  const tuesday = localDay(Date.now());
  assert.notEqual(tuesday, today);
  assert.equal(state.local.usageDays[tuesday].resumes.ana, 1);
  assert.equal(state.local.usageDays[today].resumes.ana, 150, "Monday's count is kept as it was");
});

await test("4.3 the cap is editable and shown with today's use", async () => {
  const set = await worker.call({ type: "SET_AUTOMATION", patch: { resumeCap: 1 } });
  assert.equal(set.resumeCap, 1);
  assert.deepEqual(set.today.resumes, { ana: 1 });
  assert.equal(set.today.tokens.total, 1400);
  cards("later", 1);
  const e = await runPlan([{ source: "ejobs", titles: ["later"], profile: "EU full stack" }], "Later");
  assert.equal(e.pairs[0].capped, 1, "ana already has 1 of 1 today");
  const bad = await worker.call({ type: "SET_AUTOMATION", patch: { resumeCap: 0 } });
  assert.equal(bad.resumeCap, 150, "out of range goes back to the default");
});

await test("4.3 a run started with Start is held to the same cap", async () => {
  await worker.call({ type: "SET_AUTOMATION", patch: { resumeCap: 1 } });
  cards("start", 1);
  net.requests.length = 0;
  const r = await worker.call({ type: "START", options: { source: "ejobs", searchTitle: "start" } });
  assert.equal(r.ok, true, r.error);
  const job = await until(async () => {
    const { jobs = [] } = await chrome.storage.local.get("jobs");
    return jobs.find((j) => j.title === `start ${n}` && j.detail);
  }, "the job's result");
  assert.equal(job.detail.resume.capped, true);
  assert.equal(openaiCalls(), 0);
  await worker.call({ type: "STOP" });
});

done();
