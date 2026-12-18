// Country only, in a run: a profile that bids only in Romania drops the cards
// anchored to another country before their links are opened, keeps the ones
// open to Romania, and says so in the run's counts. A profile with no country
// set bids on all of them, as every profile did before the setting existed.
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
state.local.savedProfiles = {
  "EU Romania": profile("EU", { onlyCountry: "Romania" }),
  "EU Romania only": profile("EU", { onlyCountry: "Romania", strictCountry: true, applicant: "ana-only" }),
  "EU anywhere": profile("EU", { applicant: "ana-any" })
};

const worker = await loadWorker(state);

// The locations one FirstEngineer run printed, one card each, and one
// worldwide card.
const PLACES = [
  ["Bucharest, Romania", true],
  ["Europe", true],
  ["Worldwide", true],
  ["Remote", true],
  ["Berlin, Germany", false],
  ["London, United Kingdom", false],
  ["Poland", false],
  ["Athens, Greece", false]
];

// A fresh set of cards per run, so the second plan sees them as new.
let n = 0;
let cards = [];
const deal = () => (cards = PLACES.map(([location]) => ({ ...card("ejobs", ++n, `Engineer ${n}`), location })));
fakeBoards(state, () => worker, { cards: () => cards });
fakePostings(state);

async function runPlan(profileName) {
  deal();
  net.requests.length = 0;
  const saved = await worker.call({
    type: "SAVE_PLAN",
    plan: { name: `Country ${profileName}`, enabled: false, steps: [{ source: "ejobs", titles: ["Engineer"], profile: profileName }] }
  });
  assert.equal(saved.ok, true, saved.error);
  const before = (await worker.call({ type: "GET_HISTORY" })).history.length;
  assert.equal((await worker.call({ type: "RUN_PLAN", id: saved.plan.id })).ok, true);
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === before + 1, "the plan to end", 20000);
  const [entry] = (await worker.call({ type: "GET_HISTORY" })).history;
  return entry.pairs[0];
}

const open = PLACES.filter(([, ok]) => ok).length;
const elsewhere = PLACES.length - open;

await test("a Romania-only profile keeps the cards open to Romania", async () => {
  const pair = await runPlan("EU Romania");
  assert.equal(pair.cards, PLACES.length);
  assert.equal(pair.notCountry, elsewhere);
  assert.equal(pair.accepted, open);
});

await test("the dropped cards were never listed, read or written for", async () => {
  const listed = (await worker.call({ type: "GET_STATE" })).jobs.map((j) => j.location);
  for (const [location, ok] of PLACES) {
    assert.equal(listed.includes(location), ok, location);
  }
  assert.equal(net.requests.filter((r) => r.url.startsWith("https://api.openai.com/")).length, open);
  // The collector was never even asked about them.
  const asked = new Set(
    net.requests.filter((r) => r.url.endsWith("/get-item")).map((r) => r.body?.job_title)
  );
  const dropped = cards.filter((c) => !PLACES.find(([l]) => l === c.location)[1]).map((c) => c.title);
  for (const title of dropped) assert.equal(asked.has(title), false, title);
  assert.equal(asked.size, open);
});

await test("a strict profile keeps Romania and Europe, and drops the worldwide card", async () => {
  const pair = await runPlan("EU Romania only");
  assert.equal(pair.cards, PLACES.length);
  // "Worldwide" goes with the four other countries. The card that names no
  // place at all is still kept, strict or not.
  assert.equal(pair.notCountry, 5);
  assert.equal(pair.accepted, 3);
  // GET_STATE carries every run's list, so this run's cards are picked out
  // by the keys it was just dealt.
  const keys = new Set(cards.map((c) => c.key));
  const listed = (await worker.call({ type: "GET_STATE" })).jobs.filter((j) => keys.has(j.key)).map((j) => j.location).sort();
  assert.deepEqual(listed, ["Bucharest, Romania", "Europe", "Remote"]);
});

await test("a profile with no country set bids on every card", async () => {
  const pair = await runPlan("EU anywhere");
  assert.equal(pair.cards, PLACES.length);
  assert.equal(pair.notCountry || 0, 0);
  assert.equal(pair.accepted, PLACES.length);
});

done();
