// Working Nomads and CodeMind Jobs serve both markets, as Glassdoor does: a
// US profile and an EU profile can both Start them, and each board is told
// the profile's country and market, which is how its adapter picks the lists
// it reads. A plan step opens its board for the profile it names, not the
// active one.
import assert from "node:assert/strict";
import { test, done, until, createChrome, loadWorker, quiet, fakeBoards, profile } from "./harness.mjs";

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;

state.local.profile = { ...profile("US"), apiKey: "sk-test" };
state.local.savedProfiles = {
  "EU Romania": profile("EU", { onlyCountry: "Romania" })
};
const worker = await loadWorker(state);
fakeBoards(state, () => worker, { cards: () => [] });

// What each board tab was told at START_STREAM, beside the tab's address.
const streams = [];
const inner = state.pageFor;
state.pageFor = (url, tab) => {
  const handler = inner(url, tab);
  if (!handler) return handler;
  return (message, t) => {
    if (message.type === "START_STREAM") streams.push({ url: t.url, ...message.options });
    return handler(message, t);
  };
};

const streamOn = (host) => until(() => streams.find((s) => s.url.includes(host)), `the ${host} tab`);

async function startOn(source, searchTitle) {
  for (const t of [...state.tabs.values()]) state.tabs.delete(t.id);
  streams.length = 0;
  return worker.call({ type: "START", options: { source, searchTitle, visitJobs: false, saveJobs: false } });
}

await test("a US profile starts CodeMind Jobs on the remote search, told its market", async () => {
  await worker.call({ type: "SET_PROFILE", patch: { region: "US", onlyCountry: "" } });
  const r = await startOn("codemind", "data engineer");
  assert.equal(r.ok, true, r.error);
  const stream = await streamOn("jobs.codemind.site");
  assert.equal(stream.url, "https://jobs.codemind.site/?q=data+engineer&workplace=remote");
  assert.equal(stream.region, "US");
  assert.equal(stream.country, "");
  await worker.call({ type: "STOP" });
});

await test("an EU profile starts CodeMind Jobs on its own country", async () => {
  await worker.call({ type: "SET_PROFILE", patch: { region: "EU", onlyCountry: "Romania" } });
  const r = await startOn("codemind", "java");
  assert.equal(r.ok, true, r.error);
  const stream = await streamOn("jobs.codemind.site");
  assert.equal(stream.url, "https://jobs.codemind.site/?q=java&workplace=remote&country=Romania");
  assert.equal(stream.region, "EU");
  assert.equal(stream.country, "Romania");
  await worker.call({ type: "STOP" });
});

await test("Working Nomads takes either market too", async () => {
  for (const region of ["US", "EU"]) {
    await worker.call({ type: "SET_PROFILE", patch: { region, onlyCountry: region === "EU" ? "Romania" : "" } });
    const r = await startOn("workingnomads", "data engineer");
    assert.equal(r.ok, true, `${region}: ${r.error}`);
    const stream = await streamOn("workingnomads.com");
    assert.equal(stream.region, region);
    await worker.call({ type: "STOP" });
  }
});

await test("Remotery takes either market, told the profile's country", async () => {
  for (const [region, onlyCountry] of [["US", ""], ["EU", "Romania"]]) {
    await worker.call({ type: "SET_PROFILE", patch: { region, onlyCountry } });
    const r = await startOn("remotery", "data engineer");
    assert.equal(r.ok, true, `${region}: ${r.error}`);
    const stream = await streamOn("remotery.co");
    assert.equal(stream.url, "https://www.remotery.co/remote-jobs");
    assert.equal(stream.region, region);
    assert.equal(stream.country, onlyCountry);
    await worker.call({ type: "STOP" });
  }
});

await test("the panel is told both boards serve both markets", async () => {
  const { sources } = await worker.call({ type: "GET_AUTOMATION" });
  assert.deepEqual(sources.codemind.region, ["US", "EU"]);
  assert.deepEqual(sources.workingnomads.region, ["US", "EU"]);
  assert.deepEqual(sources.remotery.region, ["US", "EU"]);
  assert.equal(sources.remotery.searchable, true);
  assert.equal(sources.codemind.name, "CodeMind Jobs");
  assert.equal(sources.codemind.searchable, true);
  assert.equal(sources.ejobs.region, "EU");
});

await test("a plan step opens its board for the profile it names, not the active one", async () => {
  // The active profile is a US one with no country; the step's is Romania's.
  await worker.call({ type: "SET_PROFILE", patch: { region: "US", onlyCountry: "" } });
  for (const t of [...state.tabs.values()]) state.tabs.delete(t.id);
  streams.length = 0;
  const saved = await worker.call({
    type: "SAVE_PLAN",
    plan: { name: "CodeMind Romania", enabled: false, steps: [{ source: "codemind", titles: ["Java"], profile: "EU Romania" }] }
  });
  assert.equal(saved.ok, true, saved.error);
  const before = (await worker.call({ type: "GET_HISTORY" })).history.length;
  assert.equal((await worker.call({ type: "RUN_PLAN", id: saved.plan.id })).ok, true);

  const stream = await streamOn("jobs.codemind.site");
  assert.equal(stream.url, "https://jobs.codemind.site/?q=Java&workplace=remote&country=Romania");
  assert.equal(stream.region, "EU");
  assert.equal(stream.profileName, undefined, "the profile's name is the worker's, not the board's");
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === before + 1, "the plan to end", 20000);
});

done();
