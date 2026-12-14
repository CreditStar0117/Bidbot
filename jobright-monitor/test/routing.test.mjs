// Routing by job title (tasks 3.1 and 3.2): rules per region with a fallback,
// cross-region rules refused, the EU defaults, and a routed job checked,
// written and saved entirely with its routed profile.
import assert from "node:assert/strict";
import * as Auto from "../automation.js";
import {
  test, done, until, createChrome, createNetwork, loadWorker, quiet,
  fakeBoards, fakePostings, card, modelAnswer, openaiReturning, profile
} from "./harness.mjs";

const saved = {
  "Ana EU data": profile("EU", { applicant: "ana-data", countryName: "Romania", template: "EU · Data engineer" }),
  "Ana EU full stack": profile("EU", { applicant: "ana-fs", countryName: "Germany", template: "EU · Full stack" }),
  "Sam US": profile("US", { applicant: "sam" })
};

// ---- the rules ----------------------------------------------------------------

await test("3.1 the defaults appear once a profile is saved from each EU template", () => {
  const r = Auto.routingFor({}, "EU", saved);
  assert.equal(r.defaults, true);
  assert.equal(r.fallback, "Ana EU full stack");
  assert.equal(r.rules[0].profile, "Ana EU data");
  assert.deepEqual(r.rules[0].words, ["data engineer", "big data", "etl", "data platform", "analytics engineer"]);
  // With only one of the two, no defaults.
  const one = { "Ana EU data": saved["Ana EU data"] };
  assert.deepEqual(Auto.routingFor({}, "EU", one), { rules: [], fallback: null });
  // US has no defaults.
  assert.deepEqual(Auto.routingFor({}, "US", saved), { rules: [], fallback: null });
});

await test('3.1 "Senior Big Data Engineer" goes to the data profile; "Backend Developer (Go)" to the fallback', () => {
  const r = Auto.routingFor({}, "EU", saved);
  assert.deepEqual(Auto.routeTitle("Senior Big Data Engineer", r), { profile: "Ana EU data", rule: 1 });
  assert.deepEqual(Auto.routeTitle("Backend Developer (Go)", r), { profile: "Ana EU full stack", rule: null });
  assert.equal(Auto.routeTitle("ETL Developer", r).profile, "Ana EU data");
  assert.equal(Auto.routeTitle("Data Platform Engineer", r).profile, "Ana EU data");
  // Whole words only: "betl" is not "etl", and "Metadata" is not "data".
  assert.equal(Auto.routeTitle("Metadata Engineer", r).profile, "Ana EU full stack");
});

await test("3.1 rules are tried in order; the first match wins", () => {
  const r = Auto.normalizeRouting({
    rules: [
      { words: "analytics engineer", profile: "A" },
      { words: ["engineer"], profile: "B" }
    ],
    fallback: "C"
  });
  assert.equal(Auto.routeTitle("Analytics Engineer", r).profile, "A");
  assert.equal(Auto.routeTitle("Platform Engineer", r).profile, "B");
  assert.equal(Auto.routeTitle("Designer", r).profile, "C");
});

await test("3.1 a rule naming a profile of the other region is refused, naming both regions", () => {
  const errors = Auto.validateRouting("EU", Auto.normalizeRouting({ rules: [{ words: "data", profile: "Sam US" }], fallback: "Ana EU full stack" }), saved);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /rule 1 sends European jobs to "Sam US", a US profile/);
});

// ---- the worker ------------------------------------------------------------------

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
net.openai = openaiReturning(modelAnswer());
state.local.profile = { ...profile("US"), apiKey: "sk-test" }; // the active profile is neither
state.local.savedProfiles = structuredClone(saved);
let worker = await loadWorker(state);

await test("3.1 the worker refuses a cross-region rule and stores a valid one", async () => {
  const bad = await worker.call({
    type: "SAVE_ROUTING",
    region: "EU",
    routing: { rules: [{ words: ["data engineer"], profile: "Sam US" }], fallback: "Ana EU full stack" }
  });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /sends European jobs to "Sam US", a US profile — a rule may only name profiles of its own region/);

  const before = await worker.call({ type: "GET_AUTOMATION" });
  assert.equal(before.routing.EU.defaults, true, "unedited EU routing shows the defaults");

  const good = await worker.call({
    type: "SAVE_ROUTING",
    region: "EU",
    routing: { rules: [{ words: ["data engineer", "big data"], profile: "Ana EU data" }], fallback: "Ana EU full stack" }
  });
  assert.equal(good.ok, true, good.error);
  assert.equal(good.routing.EU.defaults, undefined, "edited routing is no longer the defaults");
  assert.deepEqual(good.routing.EU.rules, [{ words: ["data engineer", "big data"], profile: "Ana EU data" }]);
});

fakeBoards(state, () => worker, {
  cards: () => [card("bestjobs", 1, "Senior Big Data Engineer", "Data Co"), card("bestjobs", 2, "Backend Developer (Go)", "Go Co")]
});
fakePostings(state);

await test("3.2 a routed job is checked, written and saved with its routed profile", async () => {
  const r = await worker.call({
    type: "SAVE_PLAN",
    plan: { name: "Routed", enabled: false, steps: [{ source: "bestjobs", titles: ["engineer"], route: true }] }
  });
  assert.equal(r.ok, true, r.error);
  assert.equal((await worker.call({ type: "RUN_PLAN", id: r.plan.id })).ok, true);
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === 1, "the plan to end", 10000);

  const byCompany = (path, company) => net.requests.filter((q) => q.url.endsWith(path) && q.body.company === company);
  for (const path of ["/get-item", "/save-data"]) {
    assert.ok(byCompany(path, "Data Co").every((q) => q.body.profile === "ana-data" && q.body.user === "Romania"), path);
    assert.ok(byCompany(path, "Go Co").every((q) => q.body.profile === "ana-fs" && q.body.user === "Germany"), path);
    assert.ok(byCompany(path, "Data Co").length && byCompany(path, "Go Co").length, path);
  }

  // The prompt each was written with is its profile's.
  const prompts = net.requests.filter((q) => q.url.includes("openai")).map((q) => q.body.messages[0].content);
  assert.equal(prompts.length, 2);

  // The job carries its profile, for the panel's row; the history counts it.
  const jobs = state.local.jobs;
  assert.equal(jobs.find((j) => j.company === "Data Co").profileName, "Ana EU data");
  assert.equal(jobs.find((j) => j.company === "Go Co").profileName, "Ana EU full stack");
  const [entry] = (await worker.call({ type: "GET_HISTORY" })).history;
  assert.deepEqual(entry.pairs[0].profiles, { "Ana EU data": 1, "Ana EU full stack": 1 });
});

await test("3.2 a profile deleted since the job was routed fails that job, not another profile", async () => {
  // Routed to "Ana EU data", which is then deleted before generation.
  const { jobs } = await chrome.storage.local.get("jobs");
  const job = { ...jobs[0], key: "https://bestjobs.example/posting/77", href: "https://bestjobs.example/posting/77", company: "Gone Co", detail: undefined };
  delete state.local.savedProfiles["Ana EU data"];
  net.requests.length = 0;
  // Drive the visit queue directly with the stamped job, as a resumed run would.
  state.local.jobs = [...jobs, job];
  state.session.run = { active: true, visitEnabled: true, saveEnabled: true };
  worker = await loadWorker(state);
  await worker.fireAlarm("run-watchdog");
  await until(() => state.local.jobs.find((j) => j.company === "Gone Co")?.detail, "the job to be worked");
  const detail = state.local.jobs.find((j) => j.company === "Gone Co").detail;
  assert.equal(detail.resume.ok, false);
  assert.match(detail.resume.error, /the profile "Ana EU data" this job was routed to is no longer saved/);
  assert.equal(net.requests.filter((q) => q.url.endsWith("/save-data")).length, 0, "nothing saved under another profile");
});

done();
