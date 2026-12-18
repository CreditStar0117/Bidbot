// Several titles from the panel's Start: "Software Engineer, Java Engineer"
// is two searches on the board picked, one after the other. They run as a
// plan nobody saved: each title its own pair in the run history, every job
// written with the active profile, and nothing applied to. One title is a
// run started from the panel, as before.
import assert from "node:assert/strict";
import * as Auto from "../automation.js";
import {
  test, done, until, createChrome, createNetwork, loadWorker, quiet,
  fakeBoards, fakePostings, card, modelAnswer, openaiReturning, profile
} from "./harness.mjs";

// ---- the rules ------------------------------------------------------------------

await test("titles split on commas, semicolons and new lines, each once", () => {
  assert.deepEqual(
    Auto.splitSearchTitles("Software Engineer, Full-Stack Engineer;Java Engineer\n.NET Engineer, software engineer,  "),
    ["Software Engineer", "Full-Stack Engineer", "Java Engineer", ".NET Engineer"]
  );
  assert.deepEqual(Auto.splitSearchTitles("Data Engineer"), ["Data Engineer"]);
  assert.deepEqual(Auto.splitSearchTitles(""), []);
  assert.deepEqual(Auto.splitSearchTitles(undefined), []);
  assert.deepEqual(Auto.splitSearchTitles(["Java Engineer", "Go Engineer, java engineer"]), ["Java Engineer", "Go Engineer"]);
});

await test("several titles make a plan of one step each, the active profile, Apply off", () => {
  const plan = Auto.titlesPlan({ source: "bestjobs", boardName: "BestJobs", titles: ["Java Engineer", ".NET Engineer"] });
  assert.equal(plan.name, "BestJobs · 2 titles");
  assert.equal(plan.adhoc, true);
  assert.deepEqual(
    plan.steps.map((s) => [s.source, s.titles, s.profile, s.route, s.apply, s.cap]),
    [
      ["bestjobs", ["Java Engineer"], null, false, false, Auto.DEFAULT_STEP_CAP],
      ["bestjobs", [".NET Engineer"], null, false, false, Auto.DEFAULT_STEP_CAP]
    ]
  );
  assert.deepEqual(Auto.planPairs(plan), [{ step: 0, title: "Java Engineer" }, { step: 1, title: ".NET Engineer" }]);
});

// ---- a run --------------------------------------------------------------------

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
net.openai = openaiReturning(modelAnswer());
// The active profile is not a saved one, and writes with its own template.
state.local.profile = { ...profile("EU", { resumeStyle: "DA-1", applicant: "cezar" }), apiKey: "sk-test" };
state.local.savedProfiles = { "EU Software Engineer": profile("EU", { resumeStyle: "EU-1", applicant: "cezar" }) };
const worker = await loadWorker(state);

let n = 0;
const byTitle = {
  "Software Engineer": () => [card("bestjobs", ++n, "Software Engineer", "Alpha"), card("bestjobs", ++n, "Senior Software Engineer", "Beta")],
  "Java Engineer": () => [card("bestjobs", ++n, "Java Engineer", "Gamma")],
  ".NET Engineer": () => [card("bestjobs", ++n, ".NET Engineer", "Delta")]
};
const streams = fakeBoards(state, () => worker, { cards: (title) => byTitle[title]?.() || [] });
fakePostings(state);

await test("Start with three titles searches each in turn, and writes every job with the active profile", async () => {
  const r = await worker.call({
    type: "START",
    options: { source: "bestjobs", searchTitle: "Software Engineer, Java Engineer, .NET Engineer", autoScroll: true, visitJobs: true, saveJobs: true }
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.titles, ["Software Engineer", "Java Engineer", ".NET Engineer"]);

  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === 1, "the run to end", 20000);
  const [entry] = (await worker.call({ type: "GET_HISTORY" })).history;

  assert.deepEqual(streams.map((s) => s.title), ["Software Engineer", "Java Engineer", ".NET Engineer"], "one search per title, in order");
  assert.equal(entry.kind, "plan");
  assert.equal(entry.planName, "BestJobs · 3 titles");
  assert.equal(entry.outcome, "done");
  assert.deepEqual(
    entry.pairs.map((p) => [p.title, p.profile, p.accepted, p.saved]),
    [
      ["Software Engineer", "cezar", 2, 2],
      ["Java Engineer", "cezar", 1, 1],
      [".NET Engineer", "cezar", 1, 1]
    ]
  );

  const saves = net.requests.filter((q) => q.url.endsWith("/save-data"));
  assert.deepEqual(saves.map((q) => q.body.company), ["Alpha", "Beta", "Gamma", "Delta"]);
  // The active profile's own template (DA-1), not the saved profile's (EU-1).
  for (const q of saves) {
    assert.match(q.body.resume, /class="colon"/);
    assert.doesNotMatch(q.body.resume, /class="edu-head"/);
  }
  const jobs = state.local.jobs.filter((j) => j.source === "bestjobs");
  assert.ok(jobs.every((j) => j.profileName === null && j.apply === false), JSON.stringify(jobs.map((j) => [j.profileName, j.apply])));

  // The panel was told which search was on.
  const progress = state.broadcasts.filter((m) => m.type === "PLAN_PROGRESS").map((m) => [m.index, m.pairs, m.title]);
  assert.deepEqual(progress, [[0, 3, "Software Engineer"], [1, 3, "Java Engineer"], [2, 3, ".NET Engineer"]]);
});

await test("Start with one title is a run from the panel, as before", async () => {
  streams.length = 0;
  const r = await worker.call({ type: "START", options: { source: "bestjobs", searchTitle: "Java Engineer" } });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.titles, undefined);
  await until(() => streams.length === 1, "the board to open");
  assert.equal(streams[0].title, "Java Engineer");
  await worker.call({ type: "STOP" });
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === 2, "the run to close");
  const [entry] = (await worker.call({ type: "GET_HISTORY" })).history;
  assert.equal(entry.kind, "attended");
});

await test("more than ten titles are refused before anything opens", async () => {
  streams.length = 0;
  const many = Array.from({ length: 11 }, (_, i) => `Engineer ${i + 1}`).join(", ");
  const r = await worker.call({ type: "START", options: { source: "bestjobs", searchTitle: many } });
  assert.equal(r.ok, false);
  assert.match(r.error, /at most 10 titles/);
  assert.equal(streams.length, 0);
});

await test("Stop ends a run of several titles before its next title", async () => {
  streams.length = 0;
  byTitle["Slow Engineer"] = () => [];
  const r = await worker.call({ type: "START", options: { source: "bestjobs", searchTitle: "Java Engineer, .NET Engineer, Slow Engineer" } });
  assert.equal(r.ok, true, r.error);
  await until(() => streams.length >= 1, "the first search");
  await worker.call({ type: "STOP" });
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === 3, "the run to close");
  const [entry] = (await worker.call({ type: "GET_HISTORY" })).history;
  assert.equal(entry.outcome, "stopped");
  assert.ok(streams.length < 3, `stopped after ${streams.length} searches`);
});

done();
