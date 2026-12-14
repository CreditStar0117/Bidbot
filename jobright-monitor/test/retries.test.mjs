// Retries with backoff in plan runs (task 4.2): OpenAI 429/5xx, no response
// at all, and a posting tab that never loads are tried again after 30 s,
// 2 min and 5 min; after the last try the job is left unsaved for a later run.
//
// The clock is compressed, not skipped: every timer of 20 s or more runs a
// thousand times faster, and the asked-for length of each one that runs out
// is written down, so the waits are checked as the worker asked for them. A
// load timeout cleared because the tab did load is not a wait.
import assert from "node:assert/strict";
import {
  test, done, until, createChrome, createNetwork, loadWorker, quiet,
  fakeBoards, fakePostings, card, modelAnswer, openaiReturning, profile
} from "./harness.mjs";

const realSetTimeout = globalThis.setTimeout;
const waits = [];
let scale = 1000;
globalThis.setTimeout = (fn, ms = 0, ...args) => {
  if (ms < 20000) return realSetTimeout(fn, ms, ...args);
  const asked = ms;
  return realSetTimeout(() => {
    waits.push(asked);
    fn(...args);
  }, Math.max(1, Math.round(ms / scale)));
};
const retryWaits = () => waits.filter((ms) => ms !== 25000); // not the posting tab's own load timeout

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();

state.local.profile = { ...profile("EU"), apiKey: "sk-test" };
state.local.savedProfiles = { "EU full stack": profile("EU") };

const worker = await loadWorker(state);

// One card per test: the worker's `checked` set would drop a card seen before.
let n = 0;
let boardCards = [];
fakeBoards(state, () => worker, { cards: () => boardCards });
const reads = fakePostings(state);

const answer = openaiReturning(modelAnswer());
const http = (status, message) => ({ status, json: { error: { message } } });

const { plan: saved } = await worker.call({
  type: "SAVE_PLAN",
  plan: { name: "Retry", enabled: false, steps: [{ source: "ejobs", titles: ["software engineer"], profile: "EU full stack" }] }
});

async function runOnce() {
  boardCards = [card("ejobs", ++n, `Engineer ${n}`)];
  waits.length = 0;
  net.requests.length = 0;
  const before = (await worker.call({ type: "GET_HISTORY" })).history.length;
  const started = await worker.call({ type: "RUN_PLAN", id: saved.id });
  assert.equal(started.ok, true, started.error);
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === before + 1, "the plan to end", 15000);
  const { history } = await worker.call({ type: "GET_HISTORY" });
  return { entry: history[0], pair: history[0].pairs[0], saves: net.requests.filter((r) => r.url.endsWith("/save-data")) };
}

const openaiCalls = () => net.requests.filter((r) => r.url.startsWith("https://api.openai.com/")).length;

await test("4.2 OpenAI 429, 429, 200: saved once, two retries counted, after 30 s and 2 min", async () => {
  let calls = 0;
  net.openai = (body) => (++calls <= 2 ? http(429, "Rate limit reached") : answer(body));
  const { pair, saves } = await runOnce();
  assert.equal(openaiCalls(), 3);
  assert.equal(saves.length, 1, "saved once");
  assert.equal(pair.saved, 1);
  assert.equal(pair.retries, 2);
  assert.equal(pair.failed, 0);
  assert.deepEqual(retryWaits(), [30000, 120000]);
});

await test("4.2 four failures (5xx): no save, three retries, the job left for a later run", async () => {
  net.openai = () => http(503, "The server is overloaded");
  const { pair, saves } = await runOnce();
  assert.equal(openaiCalls(), 4, "the first try and three more");
  assert.equal(saves.length, 0, "nothing reached the collector");
  assert.equal(pair.saved, 0);
  assert.equal(pair.retries, 3);
  assert.equal(pair.failed, 1);
  assert.match(pair.reasons[0].reason, /HTTP 503 .* tried 4 times; left for a later run/);
  assert.deepEqual(retryWaits(), [30000, 120000, 300000]);
  const { jobs } = await chrome.storage.local.get("jobs");
  const job = jobs.find((j) => j.title === `Engineer ${n}`);
  assert.equal(job.claim, null, "the company is not held for a job that was not saved");
});

await test("4.2 a 401 is the key's fault, not the moment's: not retried", async () => {
  net.openai = () => http(401, "Incorrect API key provided");
  const { pair } = await runOnce();
  assert.equal(openaiCalls(), 1);
  assert.equal(pair.retries, 0);
  assert.equal(pair.failed, 1);
  assert.match(pair.reasons[0].reason, /^HTTP 401 — Incorrect API key provided$/);
});

await test("4.2 no response from OpenAI is retried after its own quick tries", async () => {
  let calls = 0;
  // Two quick network retries inside the request, then the backoff.
  net.openai = (body) => (++calls <= 3 ? new TypeError("Failed to fetch") : answer(body));
  const { pair, saves } = await runOnce();
  assert.equal(saves.length, 1);
  assert.equal(pair.retries, 1);
  assert.deepEqual(retryWaits(), [30000]);
});

await test("4.2 a posting tab that does not load is opened again", async () => {
  net.openai = answer;
  let opens = 0;
  state.loads = (url) => !(url.includes("/posting/") && ++opens === 1);
  const { pair, saves } = await runOnce();
  state.loads = () => true;
  assert.equal(opens, 2, "opened twice");
  assert.equal(saves.length, 1);
  assert.equal(pair.retries, 1);
  assert.deepEqual(retryWaits(), [30000]);
});

await test("4.2 the collector not answering a save is tried again", async () => {
  net.openai = answer;
  let posts = 0;
  const ok = net.backend["/save-data"];
  net.backend["/save-data"] = (body) => (++posts === 1 ? new TypeError("Failed to fetch") : ok(body));
  const { pair } = await runOnce();
  net.backend["/save-data"] = ok;
  assert.equal(posts, 2);
  assert.equal(pair.saved, 1);
  assert.equal(pair.retries, 1);
});

await test("4.2 Stop during a retry wait ends the run at once, the job unsaved", async () => {
  scale = 1; // waits at their real length: only Stop can end this one
  net.openai = () => http(429, "Rate limit reached");
  boardCards = [card("ejobs", ++n, `Engineer ${n}`)];
  net.requests.length = 0;
  const before = (await worker.call({ type: "GET_HISTORY" })).history.length;
  assert.equal((await worker.call({ type: "RUN_PLAN", id: saved.id })).ok, true);
  await until(() => openaiCalls() === 1, "the first try");
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).current?.pairs[0].retries === 1, "the first retry wait");
  const t = Date.now();
  await worker.call({ type: "STOP" });
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === before + 1, "the plan to stop", 3000);
  assert.ok(Date.now() - t < 2000, "Stop did not wait out the 30 s");
  const { history } = await worker.call({ type: "GET_HISTORY" });
  assert.equal(history[0].outcome, "stopped");
  assert.equal(openaiCalls(), 1, "no try after Stop");
  assert.equal(net.requests.filter((r) => r.url.endsWith("/save-data")).length, 0);
  scale = 1000;
  // The stopped job is kept for the next Start; this test is done with it.
  assert.equal((await worker.call({ type: "CLEAR" })).ok, true);
});

await test("4.2 a run started from the panel is not held up: a 429 shows at once", async () => {
  net.openai = () => http(429, "Rate limit reached");
  boardCards = [card("ejobs", ++n, `Engineer ${n}`)];
  waits.length = 0;
  net.requests.length = 0;
  const r = await worker.call({ type: "START", options: { source: "ejobs", searchTitle: "software engineer" } });
  assert.equal(r.ok, true, r.error);
  const { jobs } = await until(async () => {
    const got = await chrome.storage.local.get("jobs");
    return got.jobs?.find((j) => j.title === `Engineer ${n}`)?.detail ? got : null;
  }, "the job's result");
  const job = jobs.find((j) => j.title === `Engineer ${n}`);
  assert.match(job.detail.resume.error, /^HTTP 429/);
  assert.equal(openaiCalls(), 1);
  assert.deepEqual(retryWaits(), []);
  await worker.call({ type: "STOP" });
});

void reads;
done();
