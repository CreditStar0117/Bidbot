// Glassdoor is the one board both markets use (task: EU profiles on
// Glassdoor). It lists jobs in every country, so which ones a run sees is the
// search URL's business: the profile's own country for an EU profile, and
// Glassdoor's Remote location for a US one. Every other board stays one
// market's, and Start still refuses those from the other side.
import assert from "node:assert/strict";
import { test, done, until, createChrome, loadWorker, quiet, fakeBoards, profile } from "./harness.mjs";

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;

state.local.profile = { ...profile("US"), apiKey: "sk-test" };
const worker = await loadWorker(state);
fakeBoards(state, () => worker, { cards: () => [] });

const openedUrl = (host) => [...state.tabs.values()].find((t) => t.url.includes(host))?.url || null;

async function startOn(source, searchTitle) {
  for (const t of [...state.tabs.values()]) state.tabs.delete(t.id);
  return worker.call({ type: "START", options: { source, searchTitle, visitJobs: false, saveJobs: false } });
}

await test("a US profile searches Glassdoor's Remote location, as before", async () => {
  await worker.call({ type: "SET_PROFILE", patch: { region: "US", onlyCountry: "" } });
  const r = await startOn("glassdoor", "data engineer");
  assert.equal(r.ok, true, r.error);
  const url = await until(() => openedUrl("glassdoor.com"), "the Glassdoor tab");
  assert.match(url, /_IS11047_/, url);
  assert.match(url, /remoteWorkType=1/, url);
  await worker.call({ type: "STOP" });
});

await test("an EU profile is no longer refused, and searches its own country", async () => {
  await worker.call({ type: "SET_PROFILE", patch: { region: "EU", onlyCountry: "Romania" } });
  const r = await startOn("glassdoor", "data engineer");
  assert.equal(r.ok, true, r.error);
  const url = await until(() => openedUrl("glassdoor.com"), "the Glassdoor tab");

  // Byte for byte the URL Glassdoor itself builds for a Romania remote data
  // engineer search. The offsets are not decoration: IL.0,7 says the location
  // ends at character 7 and KO8,28 says where the keyword runs, and Glassdoor
  // reads the search back out of them.
  assert.ok(
    url.startsWith("https://www.glassdoor.com/Job/romania-remote-data-engineer-jobs-SRCH_IL.0,7_IN203_KO8,28.htm"),
    url
  );
  assert.match(url, /locId=203&locT=N/, url);
  await worker.call({ type: "STOP" });
});

await test("a country Glassdoor's id is not known for falls back to Remote", async () => {
  await worker.call({ type: "SET_PROFILE", patch: { region: "EU", onlyCountry: "Atlantis" } });
  const r = await startOn("glassdoor", "data engineer");
  assert.equal(r.ok, true, r.error);
  const url = await until(() => openedUrl("glassdoor.com"), "the Glassdoor tab");
  assert.match(url, /_IS11047_/, url);
  await worker.call({ type: "STOP" });
});

await test("every other board still refuses the other market", async () => {
  await worker.call({ type: "SET_PROFILE", patch: { region: "EU", onlyCountry: "Romania" } });
  const dice = await startOn("dice", "data engineer");
  assert.equal(dice.ok, false);
  assert.equal(dice.regionMismatch, true);
  assert.match(dice.error, /Dice is a US board, but the active profile bids on European jobs/);

  await worker.call({ type: "SET_PROFILE", patch: { region: "US", onlyCountry: "" } });
  const ejobs = await startOn("ejobs", "data engineer");
  assert.equal(ejobs.ok, false);
  assert.equal(ejobs.regionMismatch, true);
  assert.match(ejobs.error, /eJobs is a European board, but the active profile bids on US jobs/);
});

await test("the panel is told Glassdoor serves both markets", async () => {
  const { sources } = await worker.call({ type: "GET_AUTOMATION" });
  assert.deepEqual(sources.glassdoor.region, ["US", "EU"]);
  assert.equal(sources.dice.region, "US");
  assert.equal(sources.ejobs.region, "EU");
});

done();
