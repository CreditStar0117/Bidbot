// What decides an application (tasks 9.3, 9.4, 11.2, 11.6 and 11.8): site
// modes, the final check, the breaker, the daily cap and pacing, generated
// answers, answers given in Needs you, and how a run counts its applications.
import assert from "node:assert/strict";
import {
  test, done, until, sleep, createChrome, createNetwork, loadWorker, quiet,
  openaiReturning, profile, applyPage, applyBackend, basicFields, applicantDetails
} from "./harness.mjs";
import * as Applying from "../applying.js";
import * as Applicant from "../applicant.js";
import * as Auto from "../automation.js";

// ---- the rules on their own ----------------------------------------------------

await test("11.2 each failed check is named", () => {
  const ok = { question: "Email", required: true, allowed: true, kept: true, value: "a@b.c", kind: "email" };
  assert.deepEqual(Applying.finalCheck({ fields: [ok] }), []);
  const failed = Applying.finalCheck({
    fields: [
      ok,
      { question: "Expected start date", required: true, allowed: false, value: null, kind: "date" },
      { question: "Phone", required: true, allowed: true, kept: false, value: "+40 7", kind: "phone" },
      { question: "I agree to marketing", required: true, allowed: true, kept: true, value: false, kind: "checkbox" },
      { question: "Nickname", required: false, allowed: false, value: null, kind: "text" }
    ],
    validation: [{ field: "f9", text: "Enter a valid postcode" }],
    situation: { kind: "challenge", reason: "a reCAPTCHA checkbox" },
    held: true,
    applyStatus: "applied",
    cap: { cap: 40, reached: true }
  });
  assert.deepEqual(failed, [
    '"Expected start date" has no answer BidBot may use',
    '"Phone" was not kept by the page',
    '"I agree to marketing" must be ticked, and the profile does not allow it',
    "the form shows: Enter a valid postcode",
    "a challenge is on the page: a reCAPTCHA checkbox",
    "the resume is held for review",
    "the record is already marked applied",
    "today's application cap of 40 is reached"
  ]);
});

await test("11.2 modes: automatic with an adapter, supervised without, the person's choice over both, the guard over all", () => {
  assert.equal(Applying.siteMode({ host: "jobs.lever.co", adapter: "lever", sites: {} }), "automatic");
  assert.equal(Applying.siteMode({ host: "careers.acme.example", adapter: null, sites: {} }), "supervised");
  assert.equal(Applying.siteMode({ host: "jobs.lever.co", adapter: "lever", sites: { "jobs.lever.co": { mode: "assist" } } }), "assist");
  assert.equal(Applying.siteMode({ host: "x.example", adapter: null, sites: { "x.example": { mode: "automatic" } } }), "automatic");
  assert.equal(Applying.siteMode({ host: "jobs.lever.co", adapter: "lever", sites: {}, guard: true }), "supervised");
  assert.equal(Applying.SUPERVISED_ONLY, false, "lifted: the never-twice guards and receipts are in");
});

await test("11.2 the breaker: three engine failures in a row trip an automatic site; the person's part never counts", () => {
  let site = {};
  for (let i = 0; i < 2; i++) ({ site } = Applying.breakerStep(site, { kind: "not-kept", mode: "automatic" }));
  for (const kind of ["signin", "challenge", "question", "code"]) ({ site } = Applying.breakerStep(site, { kind, mode: "automatic" }));
  assert.equal(site.failures, 2, "sign-ins, challenges and questions leave the count alone");
  const third = Applying.breakerStep(site, { kind: "no-submit", mode: "automatic" });
  assert.equal(third.tripped, true);
  assert.equal(third.site.mode, "supervised");
  let reset = Applying.breakerStep({ failures: 2 }, { kind: "confirmed", mode: "automatic" });
  assert.equal(reset.site.failures, 0, "a confirmation clears the count");
  reset = Applying.breakerStep({ failures: 2 }, { kind: "validation", mode: "supervised" });
  assert.equal(reset.tripped, false, "a supervised site has nothing to drop to");
});

await test("11.8 the notification counts the applications", () => {
  const pair = (saved, held) => ({ ...Object.fromEntries(Auto.RUN_COUNTS.map((k) => [k, 0])), saved, held });
  const apps = [
    ...Array.from({ length: 24 }, (_, i) => ({ id: `a${i}`, outcome: "confirmed" })),
    ...Array.from({ length: 3 }, (_, i) => ({ id: `n${i}`, outcome: "needs-you" })),
    { id: "c1", outcome: "closed" }
  ];
  const entry = { planName: "Morning EU", outcome: "done", pairs: [pair(20, 3), pair(11, 1)], applications: apps };
  assert.equal(Auto.runSummary(entry), "Morning EU: 31 saved, 4 held, 24 applied, 3 need you");
  assert.equal(Auto.runSummary({ ...entry, applications: [] }), "Morning EU: 31 saved, 4 held", "no applying, no counts");
  assert.equal(
    Auto.runSummary({ ...entry, applyCapReached: [{ applicant: "ana", cap: 40 }] }),
    "Morning EU: 31 saved, 4 held, 24 applied, 3 need you, application cap reached for ana"
  );
});

// ---- the worker ------------------------------------------------------------------

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
const longAnswer = "I want to join because the role builds data pipelines in Python and Kafka, which is what I have done for six years. ".repeat(6);
net.openai = openaiReturning(longAnswer);

const master = "Ana — Senior Engineer at Acme, 2018 – Present. Built pipelines in Python and Kafka. BSc Computer Science, Politehnica, 2014.";
state.local.profile = { ...profile("EU", { ...applicantDetails, masterResume: master, storedAnswers: "Q: How did you hear about us?\nA: Job board" }), apiKey: "sk-test" };
state.local.savedProfiles = {};

const pages = new Map();
state.pageFor = (url) => {
  const page = pages.get(url);
  return page ? (m, t, frameId) => page.answer(m, t, frameId) : null;
};
const db = applyBackend(net);
let worker = await loadWorker(state);

let offset = 0;
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + offset;
const nextMinute = () => (offset += 61 * 1000);

const applying = () => state.local.applying || { jobs: [], held: [], sites: {} };
const jobFor = (recordId) => applying().jobs.find((j) => j.recordId === recordId);
const url = (n, host = "ats.example") => `https://${host}/jobs/${n}`;

// A saved job in the list whose posting is the form itself.
async function apply(n, page, { host = "ats.example" } = {}) {
  pages.set(url(n, host), page);
  db.records[n] = { id: n, status: "saved", apply_status: "none" };
  const job = {
    key: url(n, host),
    href: url(n, host),
    title: `Engineer ${n}`,
    company: `Firm ${n}`,
    detail: {
      ok: true,
      descriptionText: "Build data pipelines in Python and Kafka for a payments company.",
      resume: { ok: true, html: "<p>Senior Engineer. Python, Kafka.</p>", coverletter: "Dear team, I would like to apply." },
      save: { ok: true, id: n, recordStatus: "saved" },
      apply: { kind: "unknown", host }
    }
  };
  state.local.jobs = [...(state.local.jobs || []).filter((j) => j.key !== job.key), job];
  const r = await worker.call({ type: "APPLY_JOB", key: job.key });
  assert.equal(r.ok, true, r.error);
  return r.id;
}

const settled = (n) => until(() => ["needs-you", "waiting-approval", "confirmed", "closed", "already-applied"].includes(jobFor(n)?.state) && jobFor(n), `job ${n} to settle`, 30000);

await test("11.2 an unanswered required field goes to Needs you, naming it", async () => {
  await apply(1, applyPage({ url: url(1), adapter: "test", steps: [[...basicFields(), { id: "f5", kind: "date", question: "Expected start date", required: true }]] }));
  const job = await settled(1);
  assert.equal(job.state, "needs-you");
  assert.equal(job.need.kind, "question");
  assert.match(job.need.reason, /Expected start date/);
  assert.deepEqual(job.need.questions.map((q) => q.question), ["Expected start date"]);
  assert.equal(pages.get(url(1)).submits, 0);
});

await test("11.2 a validation message that will not clear goes to Needs you with its text", async () => {
  await apply(2, applyPage({ url: url(2), adapter: "test", steps: [basicFields()], validation: () => [{ field: "f3", text: "This email is already in use" }] }));
  const job = await settled(2);
  assert.equal(job.need.kind, "validation");
  assert.match(job.need.reason, /This email is already in use/);
  assert.equal(pages.get(url(2)).fills.filter((f) => f.id === "f3").length, 2, "filled once more, then left to the person");
});

await test("11.2 a challenge on the form goes to Needs you; nothing is filled", async () => {
  const page = applyPage({ url: url(3), adapter: "test", steps: [basicFields()], situation: { kind: "challenge", reason: "an hCaptcha check" } });
  await apply(3, page);
  const job = await settled(3);
  assert.equal(job.need.kind, "challenge");
  assert.equal(page.fills.length, 0);
  assert.ok(job.tabId, "the tab is kept open for the person");
});

await test("11.2 three engine failures switch a site to supervised and notify", async () => {
  const host = "flaky.example";
  for (const n of [10, 11, 12]) {
    await apply(n, applyPage({ url: url(n, host), adapter: "test", steps: [basicFields()], keep: (f) => f.kind !== "email" }), { host });
    const job = await settled(n);
    assert.equal(job.need.kind, "not-kept");
    assert.equal(job.mode, "automatic", `job ${n} ran automatic`);
  }
  assert.equal(applying().sites[host].mode, "supervised");
  assert.equal(applying().sites[host].by, "breaker");
  const note = state.notifications.find((x) => x.id === `apply-site:${host}`);
  assert.match(note.message, /flaky\.example switched to supervised after 3 failed applications in a row/);
});

await test("11.2 three sign-ins in a row do not", async () => {
  const host = "signin.example";
  for (const n of [13, 14, 15]) {
    await apply(n, applyPage({ url: url(n, host), adapter: "test", steps: [basicFields()], situation: { kind: "signin", reason: "a sign-in form where the application should be" } }), { host });
    const job = await settled(n);
    assert.equal(job.need.kind, "signin");
    // A notification at once.
    assert.ok(state.notifications.some((x) => x.id === `apply-signin:${job.id}`), "the person is told at once");
  }
  assert.notEqual(applying().sites[host]?.mode, "supervised");
  assert.equal(applying().sites[host]?.failures || 0, 0);
});

await test("10.5 after the sign-in page turns into the form, the job carries on with no second Needs-you entry", async () => {
  const page = pages.get(url(13, "signin.example"));
  const before = db.receipts.filter((r) => r.record_id === 13).length;
  nextMinute();
  page.situation = null; // the person signed in
  await until(() => jobFor(13).state === "confirmed", "the job to carry on after the sign-in", 30000);
  assert.equal(db.receipts.filter((r) => r.record_id === 13 && r.outcome === "needs-you").length, before, "no second Needs-you entry");
  assert.equal(page.submits, 1);
});

await test("11.6 the 41st application of the day waits for the next day", async () => {
  // 40 submitted today for this applicant.
  const d = new Date(Date.now());
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  state.local.usageDays = { [today]: { resumes: {}, tokens: { prompt: 0, completion: 0, total: 0 }, applications: { ana: 40 } } };
  const page = applyPage({ url: url(20), adapter: "test", steps: [basicFields()] });
  await apply(20, page);
  await until(() => jobFor(20)?.capWait, "the job to wait for tomorrow", 10000);
  assert.equal(jobFor(20).state, "queued");
  assert.equal(jobFor(20).waitUntil, Applying.nextDay(Date.now()));
  assert.match(jobFor(20).reason, /today's application cap of 40 is reached/);
  assert.equal(page.messages.length, 0, "nothing was opened");

  // Tomorrow.
  offset += Applying.nextDay(Date.now()) - Date.now() + 1000;
  await worker.fireAlarm("apply-watchdog");
  await until(() => jobFor(20).state === "confirmed", "the job to go on the next day", 30000);
});

await test("11.6 two submissions are at least 60 s apart", async () => {
  nextMinute();
  const a = applyPage({ url: url(21), adapter: "test", steps: [basicFields()] });
  const b = applyPage({ url: url(22), adapter: "test", steps: [basicFields()] });
  await apply(21, a);
  await apply(22, b);
  await until(() => jobFor(21).state === "confirmed", "the first submission", 30000);
  await until(() => /since the last submission/.test(jobFor(22).reason || ""), "the second to wait", 30000);
  assert.equal(b.submits, 0, "not yet");
  offset += 61 * 1000;
  await until(() => jobFor(22).state === "confirmed", "the second submission", 30000);
  assert.ok(jobFor(22).submittedAt - jobFor(21).submittedAt >= 60 * 1000, "a minute apart");
});

// ---- 9.3 generated answers ---------------------------------------------------------

const why = { id: "g1", kind: "textarea", question: "Why do you want to join us?", required: true, maxLength: 300 };
const clearance = { id: "g2", kind: "radio", question: "Do you hold an active security clearance?", required: true, options: ["Yes", "No"] };

await test("9.3 a generated answer carries no applicant detail, fits the limit and is marked generated", async () => {
  nextMinute();
  const calls = net.openaiCalls;
  const page = applyPage({ url: url(30), adapter: "test", steps: [[...basicFields(), why, clearance]] });
  await apply(30, page);
  const job = await settled(30);
  assert.equal(net.openaiCalls, calls + 1, "asked once");

  const request = net.requests.filter((r) => r.url.startsWith("https://api.openai.com/")).pop();
  const sent = JSON.stringify(request.body);
  for (const value of Applicant.privateValues(state.local.profile)) {
    assert.ok(!sent.includes(value), `the request must not carry "${value}"`);
  }
  assert.match(sent, /Why do you want to join us\?/);
  assert.match(sent, /payments company/, "the job description");
  assert.match(sent, /Senior Engineer\. Python, Kafka\./, "the tailored resume");
  assert.match(sent, /Politehnica/, "the master resume");
  assert.match(sent, /300 characters/, "the limit");

  const filled = page.fills.find((f) => f.id === "g1").value;
  assert.ok(filled.length <= 300, `fits: ${filled.length}`);
  assert.equal(job.fields.find((f) => f.question === why.question).source, "generated");

  // The clearance question is protected: Needs you, never guessed.
  assert.equal(job.need.kind, "question");
  assert.match(job.need.reason, /security clearance/);
});

await test("9.4 an answer given in Needs you is stored, the job goes on, and the next form is filled with it", async () => {
  const calls = net.openaiCalls;
  const r = await worker.call({
    type: "APPLY_CONTINUE",
    id: jobFor(30).id,
    answers: [{ question: clearance.question, answer: "No" }]
  });
  assert.equal(r.ok, true, r.error);
  await until(() => jobFor(30).state === "confirmed", "the job to go on", 30000);
  assert.equal(net.openaiCalls, calls, "9.3: the second ask used the cache");
  assert.match(state.local.profile.storedAnswers, /Q: Do you hold an active security clearance\?\nA: No/, "remembered on the profile");
  const receipt = db.receipts.find((x) => x.record_id === 30 && x.outcome === "confirmed");
  assert.equal(receipt.fields.find((f) => f.question === clearance.question).source, "person");

  // The next form with the same question needs no one.
  nextMinute();
  const next = applyPage({ url: url(31), adapter: "test", steps: [[...basicFields(), { ...clearance, id: "h2" }]] });
  await apply(31, next);
  const job = await settled(31);
  assert.equal(job.state, "confirmed");
  assert.equal(next.fills.find((f) => f.id === "h2").value, "No");
});

await test("9.3 with generated answers off, a required open question goes to Needs you", async () => {
  state.local.profile = { ...state.local.profile, generatedAnswers: false };
  const calls = net.openaiCalls;
  await apply(32, applyPage({ url: url(32), adapter: "test", steps: [[...basicFields(), { ...why, id: "k1" }]] }));
  const job = await settled(32);
  assert.equal(net.openaiCalls, calls, "nothing was asked");
  assert.equal(job.need.kind, "question");
  assert.match(job.need.reason, /generated answers are off/);
  state.local.profile = { ...state.local.profile, generatedAnswers: true };
});

await test("11.2 assist fills and stops; the person marks it applied", async () => {
  await worker.call({ type: "APPLY_SITE_MODE", host: "assist.example", mode: "assist" });
  const page = applyPage({ url: url(33, "assist.example"), adapter: "test", steps: [basicFields()] });
  await apply(33, page, { host: "assist.example" });
  const job = await settled(33);
  assert.equal(job.need.kind, "assist");
  assert.equal(page.submits, 0);
  const r = await worker.call({ type: "APPLY_MARK", id: job.id });
  assert.equal(r.ok, true, r.error);
  assert.equal(jobFor(33).state, "confirmed");
  assert.equal(db.records[33].applied_by, "person");
});

await test("11.5 at most five Needs-you tabs stay open", async () => {
  const open = () => applying().jobs.filter((j) => j.state === "needs-you" && j.tabId != null);
  for (const n of [50, 51, 52, 53, 54, 55]) {
    await apply(n, applyPage({ url: url(n), steps: [basicFields()], situation: { kind: "code", reason: "a verification code was asked for" } }));
    await settled(n);
  }
  assert.ok(open().length <= 5, `${open().length} open`);
  const closed = applying().jobs.filter((j) => j.state === "needs-you" && j.tabId == null);
  assert.ok(closed.length >= 1, "the oldest gave up its tab");
  assert.ok(closed.every((j) => j.url), "and keeps its link to reopen");
});

done();
