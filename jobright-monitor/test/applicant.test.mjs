// Applicant details, stored answers and application preferences on profiles
// (task 7.1): they round-trip with the profile, a routed job is applied with
// its routed profile's details, the seed questions are asked once, and no
// request to OpenAI ever carries any of it.
import assert from "node:assert/strict";
import * as Applicant from "../applicant.js";
import {
  test, done, until, createChrome, createNetwork, loadWorker, quiet,
  fakeBoards, fakePostings, card, modelAnswer, openaiReturning, profile
} from "./harness.mjs";

// Each value is one no resume, prompt or posting in this test contains.
const anaData = {
  apFirstName: "Anastasia",
  apLastName: "Popescu-Data",
  apEmail: "ana.data@private.example",
  apPhoneCode: "+40",
  apPhone: "711 222 333",
  apCity: "Cluj-Napoca",
  apCountry: "Romania",
  apLinkedIn: "https://linkedin.example/in/ana-data",
  apWorkAuth: "EU: yes\nUS: no",
  apSponsorship: "US: yes",
  apNoticePeriod: "Ninety days notice",
  apSalary: "91357",
  apSalaryCurrency: "EUR",
  apLanguages: "English: C1\nRomanian: Native",
  storedAnswers: "Q: How did you hear about us?\nA: Through the Zebra newsletter\n\nQ: Do you have a non-compete agreement?\nA: No, none at all"
};
const anaFs = {
  ...anaData,
  apLastName: "Popescu-Fullstack",
  apEmail: "ana.fs@private.example",
  apNoticePeriod: "Thirty days notice",
  storedAnswers: "Q: How did you hear about us?\nA: A friend called Mirela"
};

// ---- the module -------------------------------------------------------------------

await test("7.1 stored answers read as Q:/A: blocks; a repeated question replaces the earlier one", () => {
  const { answers, errors } = Applicant.parseAnswers(
    "Q: How did you hear about us?\nA: Job board\n\nQ: Why us?\nA: First line\nsecond line\n\nQ: how did you hear about US\nA: LinkedIn"
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(answers.map((a) => [a.question, a.answer]), [
    ["Why us?", "First line\nsecond line"],
    ["how did you hear about US", "LinkedIn"]
  ]);
  assert.match(Applicant.parseAnswers("Q: Lonely question").errors[0], /has no "A:" line/);
  assert.match(Applicant.parseAnswers("stray text\nQ: x\nA: y").errors[0], /outside a Q:\/A: block/);
});

await test("7.1 a question is matched whatever its case, accents, punctuation and filler words", () => {
  assert.equal(Applicant.normalizeQuestion("Please tell us your Notice Period!"), "tell us notice period");
  assert.equal(Applicant.normalizeQuestion("Aveți drept de muncă în UE?"), "aveti drept de munca in ue");
  const p = { storedAnswers: "Q: What is your notice period?\nA: One month" };
  assert.equal(Applicant.storedAnswer(p, "what is the notice period")?.answer, "One month");
  assert.equal(Applicant.storedAnswer(p, "What is your salary?"), null);
});

await test("7.1 addAnswer replaces the same question and appends a new one", () => {
  let text = Applicant.addAnswer("", "How did you hear about us?", "Job board");
  text = Applicant.addAnswer(text, "Why us?", "The product");
  text = Applicant.addAnswer(text, "how did you hear about us", "LinkedIn");
  assert.equal(text, "Q: how did you hear about us\nA: LinkedIn\n\nQ: Why us?\nA: The product");
});

await test("7.1 details are read per country; diversity answers default to prefer not to say", () => {
  const d = Applicant.detailsOf(anaData);
  assert.equal(d.name.full, "Anastasia Popescu-Data");
  assert.equal(d.phone.full, "+40 711 222 333");
  assert.equal(Applicant.pairValue(d.workAuth, "eu"), "yes");
  assert.equal(Applicant.pairValue(d.sponsorship, "US"), "yes");
  assert.equal(Applicant.pairValue(d.sponsorship, "UK"), null, "a country not listed is unknown, not no");
  assert.deepEqual(d.languages, [{ language: "English", level: "C1" }, { language: "Romanian", level: "Native" }]);
  assert.deepEqual(d.diversity, { gender: "Prefer not to say", ethnicity: "Prefer not to say", veteran: "Prefer not to say", disability: "Prefer not to say" });
  const prefs = Applicant.preferencesOf({});
  assert.deepEqual(prefs, { consentMarketing: false, consentTalentPool: false, attestation: false, generatedAnswers: true, siteModes: {} });
});

await test("7.1 what cannot be read is refused", () => {
  const errors = Applicant.validate({
    apEmail: "not-an-address",
    apPhoneCode: "40",
    apWorkAuth: "EU: maybe",
    apSponsorship: "no colon here",
    apWorkMode: "sometimes",
    storedAnswers: "Q: dangling",
    siteModes: { "boards.greenhouse.io": "turbo" }
  });
  assert.equal(errors.length, 7, errors.join("\n"));
  assert.deepEqual(Applicant.validate(anaData), []);
});

// ---- the worker ------------------------------------------------------------------

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
net.openai = openaiReturning(modelAnswer());
state.local.profile = { ...profile("US"), apiKey: "sk-test" };
state.local.savedProfiles = {
  "Ana EU data": profile("EU", { applicant: "ana-data", template: "EU · Data engineer", ...anaData }),
  "Ana EU full stack": profile("EU", { applicant: "ana-fs", template: "EU · Full stack", ...anaFs })
};
let worker = await loadWorker(state);

await test("7.1 details, stored answers and preferences round-trip with the profile", async () => {
  const fresh = await worker.call({ type: "GET_PROFILE" });
  assert.equal(fresh.profile.apGender, "Prefer not to say", "defaults on a profile saved before applying existed");
  assert.equal(fresh.profile.generatedAnswers, true);
  assert.equal(fresh.profile.attestation, false);
  assert.deepEqual(fresh.profile.siteModes, {});

  const set = await worker.call({ type: "SET_PROFILE", patch: { ...anaData, attestation: true, siteModes: { "jobs.lever.co": "supervised" } } });
  assert.equal(set.ok, true, set.error);
  const back = (await worker.call({ type: "GET_PROFILE" })).profile;
  for (const [k, v] of Object.entries(anaData)) assert.equal(back[k], v, k);
  assert.equal(back.attestation, true);
  assert.deepEqual(back.siteModes, { "jobs.lever.co": "supervised" });

  // Kept under a name, and loaded back.
  const saved = await worker.call({ type: "SAVE_PROFILE_AS", name: "Kept", profile: back });
  assert.equal(saved.ok, true, saved.error);
  assert.equal(state.local.savedProfiles.Kept.apiKey, undefined, "never the key");
  const loaded = await worker.call({ type: "LOAD_PROFILE", name: "Kept" });
  for (const [k, v] of Object.entries(anaData)) assert.equal(loaded.fields[k], v, k);
  assert.equal(loaded.fields.attestation, true);
  assert.deepEqual(loaded.fields.siteModes, { "jobs.lever.co": "supervised" });
});

await test("7.1 Save refuses details that cannot be read, and keeps what was there", async () => {
  const r = await worker.call({ type: "SET_PROFILE", patch: { apWorkAuth: "EU yes" } });
  assert.equal(r.ok, false);
  assert.match(r.error, /^applicant details: work authorisation line 1 "EU yes" is not "name: value"/);
  assert.equal(state.local.profile.apWorkAuth, anaData.apWorkAuth);
});

await test("7.1 the seed questions are asked once: answers land in the details and stored answers", async () => {
  state.local.profile = { ...profile("US"), apiKey: "sk-test" };
  worker = await loadWorker(state);
  assert.equal((await worker.call({ type: "GET_PROFILE" })).profile.applySeeded, false);
  const r = await worker.call({
    type: "SEED_APPLY",
    answers: { heard: "Job board", relocation: "No", workMode: "remote", earliestStart: "Two weeks after an offer" }
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.profile.applySeeded, true);
  assert.equal(r.profile.apRelocation, "no");
  assert.equal(r.profile.apWorkMode, "remote");
  assert.equal(r.profile.apEarliestStart, "Two weeks after an offer");
  assert.equal(Applicant.storedAnswer(r.profile, "How did you hear about this job?")?.answer, "Job board");
  // Skipping settles it too, and changes nothing else.
  state.local.profile = { ...profile("US"), apiKey: "sk-test" };
  const skipped = await worker.call({ type: "SEED_APPLY", answers: {} });
  assert.equal(skipped.profile.applySeeded, true);
  assert.equal(skipped.profile.storedAnswers, "");
});

fakeBoards(state, () => worker, {
  cards: () => [card("bestjobs", 1, "Senior Big Data Engineer", "Data Co"), card("bestjobs", 2, "Backend Developer (Go)", "Go Co")]
});
fakePostings(state);

await test("7.1 a routed job is applied with its routed profile's details and answers", async () => {
  const r = await worker.call({
    type: "SAVE_ROUTING",
    region: "EU",
    routing: { rules: [{ words: ["data engineer"], profile: "Ana EU data" }], fallback: "Ana EU full stack" }
  });
  assert.equal(r.ok, true, r.error);
  const plan = await worker.call({
    type: "SAVE_PLAN",
    plan: { name: "Routed", enabled: false, steps: [{ source: "bestjobs", titles: ["engineer"], route: true }] }
  });
  assert.equal((await worker.call({ type: "RUN_PLAN", id: plan.plan.id })).ok, true);
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === 1, "the plan to end", 10000);

  const keyOf = (company) => state.local.jobs.find((j) => j.company === company).key;
  const data = await worker.call({ type: "APPLICATION_PROFILE", key: keyOf("Data Co") });
  assert.equal(data.ok, true, data.error);
  assert.equal(data.profileName, "Ana EU data");
  assert.equal(data.details.email, "ana.data@private.example");
  assert.equal(data.details.noticePeriod, "Ninety days notice");
  assert.equal(data.answers.find((a) => /hear about us/.test(a.question)).answer, "Through the Zebra newsletter");

  const fs = await worker.call({ type: "APPLICATION_PROFILE", key: keyOf("Go Co") });
  assert.equal(fs.profileName, "Ana EU full stack");
  assert.equal(fs.details.email, "ana.fs@private.example");
  assert.equal(fs.details.name.last, "Popescu-Fullstack");
  assert.equal(fs.answers.find((a) => /hear about us/.test(a.question)).answer, "A friend called Mirela");
});

await test("7.1 no OpenAI request body carries an applicant detail or stored answer", async () => {
  const openai = net.requests.filter((q) => q.url.startsWith("https://api.openai.com/"));
  assert.ok(openai.length >= 2, "the jobs were written");
  const secrets = [...Applicant.privateValues(anaData), ...Applicant.privateValues(anaFs)];
  assert.ok(secrets.length > 15);
  for (const q of openai) {
    const body = JSON.stringify(q.body);
    for (const s of secrets) assert.ok(!body.includes(s), `an OpenAI request carried "${s}"`);
  }
  // Nor does the save to the collector, which files the resume.
  for (const q of net.requests.filter((r) => r.url.endsWith("/save-data"))) {
    const body = JSON.stringify(q.body);
    for (const s of secrets) assert.ok(!body.includes(s), `a save carried "${s}"`);
  }
});

done();
