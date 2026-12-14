// Pages saved from real sites, in the person's own browser, with scripts and
// personal details removed (test/fixtures/apply/postings, greenhouse, lever,
// vistulo). What BidBot reads on each: the Apply control on a board's
// posting (task 8.4), the form, its confirmation or closed page; and the
// engine alone on two forms from sites with no adapter (task 10.6): filled,
// waiting for Approve, never submitted on its own.
import assert from "node:assert/strict";
import * as Auto from "../automation.js";
import * as Applying from "../applying.js";
import { startBrowser } from "./browser.mjs";
import {
  test, done, until, createChrome, createNetwork, loadWorker, quiet,
  openaiReturning, profile, applyBackend, applicantDetails
} from "./harness.mjs";

const SAVED = "/test/fixtures/apply";
const browser = await startBrowser({ port: 9334 });

// ---- the Apply control on each board's saved posting -------------------------------

// [posting, what FIND_APPLY reports, where the job then applies]
const POSTINGS = [
  ["remjobs", { kind: "person", need: "no-form", label: "Unlock to apply" }, { kind: "person", host: "remjobs.works" }],
  ["bestjobs", { kind: "person", need: "no-form", label: "Apply by phone" }, { kind: "person", host: "bestjobs.eu" }],
  ["glassdoor", { kind: "person", need: "signin", label: "Sign in to apply" }, { kind: "person", host: "glassdoor.com" }],
  ["ejobs", { kind: "board", label: "Aplică extern" }, { kind: "board", host: "ejobs.ro" }],
  ["jobgether", { kind: "board", label: "APPLY" }, { kind: "board", host: "jobgether.com" }],
  ["hipo", { kind: "link", url: /^https:\/\/www\.hipo\.ro\/locuri-de-munca\/login\?redirect=.*273425/ }, { kind: "board", host: "hipo.ro" }],
  ["dice", { kind: "link", url: /^https:\/\/www\.dice\.com\/dashboard\/login\?redirectUrl=.*wizard/ }, { kind: "board", host: "dice.com" }],
  ["builtin", { kind: "link", url: /^https:\/\/builtin\.com\/job\/.*\?handler=ApplyRedirect$/ }, { kind: "board", host: "builtin.com" }],
  ["devjob", { kind: "link", url: /^https:\/\/vistulo\.com\/apply\// }, { kind: "link", host: "vistulo.com" }],
  ["firstengineer", { kind: "link", url: /^https:\/\/job-boards\.greenhouse\.io\/pingidentity\/jobs\/8975015002$/ }, { kind: "link", host: "job-boards.greenhouse.io" }]
];

const kitOn = async (page, file) => {
  await page.goto(`${SAVED}/${file}.html`);
  await page.injectIsolated(["pagecheck.js", "content-apply-kit.js"]);
  return page.deliver({ type: "APPLY_SCAN" });
};

try {
  const page = await browser.newPage();

  for (const [name, found, target] of POSTINGS) {
    await test(`8.4 saved ${name} posting: ${found.kind}${found.need ? ` (${found.need})` : ""}, applying on ${target.host}`, async () => {
      await page.goto(`${SAVED}/postings/${name}.html`);
      await page.injectIsolated(["pagecheck.js", "applylink.js"]);
      const r = await page.deliver({ type: "FIND_APPLY" });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.kind, found.kind, JSON.stringify(r));
      if (found.need) assert.equal(r.need, found.need);
      if (found.label) assert.equal(r.label, found.label);
      if (found.url) assert.match(r.url, found.url);
      const posting = await page.run(() => document.baseURI);
      const t = Auto.applyTarget(r, posting);
      assert.equal(t.kind, target.kind, JSON.stringify(t));
      assert.equal(t.host, target.host);
      if (t.kind === "person") assert.equal(t.need, found.need);
    });
  }

  await test("8.4 RemJobs' cards for other jobs are not this job's Apply", async () => {
    await page.goto(`${SAVED}/postings/remjobs.html`);
    const others = await page.run(() => [...document.querySelectorAll("a")].filter((a) => /^\s*apply\s*$/i.test(a.textContent)).length);
    assert.ok(others >= 2, "the saved page has Apply links on other jobs' cards");
    await page.injectIsolated(["pagecheck.js", "applylink.js"]);
    assert.equal((await page.deliver({ type: "FIND_APPLY" })).kind, "person");
  });

  await test("8.4 “Sign in to apply”, “Unlock to apply” and “Apply by phone” are never pressed", async () => {
    for (const name of ["glassdoor", "remjobs", "bestjobs"]) {
      await page.goto(`${SAVED}/postings/${name}.html`);
      await page.injectIsolated(["pagecheck.js", "applylink.js"]);
      const r = await page.deliver({ type: "PRESS_APPLY" });
      assert.equal(r.pressed, false, `${name}: ${JSON.stringify(r)}`);
      assert.deepEqual(await page.clicks(), [], `${name}: nothing clicked`);
    }
  });

  await test("8.4 the saved Himalayas page is a security check: reported, never answered", async () => {
    await page.goto(`${SAVED}/postings/himalayas-challenge.html`);
    await page.injectIsolated(["pagecheck.js", "applylink.js"]);
    const blocked = await page.evalIn(page.world, "JSON.stringify(globalThis.BidbotPageCheck.blocked(document))");
    assert.equal(JSON.parse(blocked)?.kind, "challenge", blocked);
    assert.equal((await page.deliver({ type: "FIND_APPLY" })).kind, "none");
    assert.deepEqual(await page.clicks(), []);
  });

  // ---- where the links lead: the forms, saved ----------------------------------

  await test("8.4 DevJob.ro's link leads to Vistulo's own form: resume, name, email, phone", async () => {
    const scan = await kitOn(page, "vistulo/form");
    assert.equal(scan.ok, true, scan.error);
    assert.equal(scan.hasForm, true);
    assert.equal(scan.hasFile, true);
    assert.equal(scan.adapter, null, "no adapter for vistulo.com");
    assert.equal(scan.situation, null);
    const kinds = scan.fields.map((f) => f.kind);
    for (const k of ["file", "phone"]) assert.ok(kinds.includes(k), `a ${k} field: ${kinds}`);
    for (const q of [/name/i, /e-?mail/i]) assert.ok(scan.fields.some((f) => q.test(f.question)), `a field for ${q}`);
    assert.ok(!scan.fields.some((f) => f.kind === "select" && /^\+\d/.test(f.options?.[0]?.label || "")), "the dial-code select is part of the phone, not a question");
  });

  await test("8.4 FirstEngineer's link leads to the Greenhouse posting, which is itself the form", async () => {
    const scan = await kitOn(page, "greenhouse/form");
    assert.equal(scan.hasForm, true);
    assert.equal(scan.situation, null);
    const files = scan.fields.filter((f) => f.kind === "file").map((f) => f.question.replace(/[*✱]\s*$/, "").trim());
    assert.deepEqual(files, ["Resume/CV", "Cover Letter"], "file fields named by their group, not by “Attach”");
    for (const q of [/first name/i, /last name/i, /e-?mail/i]) assert.ok(scan.fields.some((f) => q.test(f.question)), `a field for ${q}`);
  });

  await test("8.5 the saved confirmations are recognised; nothing was submitted to reach them", async () => {
    await kitOn(page, "greenhouse/confirmation");
    assert.match((await page.deliver({ type: "APPLY_CHECK" })).confirmation || "", /thank you for applying/i);
    await kitOn(page, "lever/confirmation");
    assert.match((await page.deliver({ type: "APPLY_CHECK" })).confirmation || "", /application submitted/i);
  });

  await test("8.5 a saved Lever posting that is gone reads as closed", async () => {
    const scan = await kitOn(page, "lever/closed");
    assert.equal(scan.situation?.kind, "closed", JSON.stringify(scan.situation));
  });

  await test("8.5 Lever's form with its invisible hCaptcha frame is still the form", async () => {
    const scan = await kitOn(page, "lever/form");
    assert.equal(scan.hasForm, true);
    assert.equal(scan.situation, null, JSON.stringify(scan.situation));
    assert.deepEqual(await page.clicks(), []);
  });

  for (const p of page.problems.filter((p) => !/404|net::/.test(p))) console.log(`     page: ${p}`);
} catch (err) {
  await browser.close();
  throw err;
}

// ---- 10.6 the engine alone, in the real worker ---------------------------------------

// The pages are opened first: the worker's network stand-in replaces fetch.
const opened = {};
for (const file of ["vistulo/form", "lever/form"]) {
  opened[file] = await browser.newPage(`${SAVED}/${file}.html`);
  await opened[file].injectIsolated(["pagecheck.js", "content-apply-kit.js"]);
}

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
net.openai = openaiReturning(
  "I have worked with Calypso for four years, configuring trade capture, pricing and the back-office workflows, and supporting its upgrades."
);
// As the setup seeds them (SEED_QUESTIONS), and two the person answered
// once in Needs you.
const STORED = [
  "Q: How did you hear about this job?\nA: LinkedIn",
  "Q: Language Skill(s) (Check all that apply)\nA: English (ENG)",
  "Q: Which university are you currently attending or did you last attend?\nA: Other"
].join("\n\n");
state.local.profile = { ...profile("EU", { ...applicantDetails, storedAnswers: STORED }), apiKey: "sk-test" };
const db = applyBackend(net);

// The tab's page is the saved form in the real browser, with the real kit in
// it: the worker's messages reach it as Chrome would deliver them.
const forms = new Map();
const seen = [];
state.pageFor = (url) => {
  const page = forms.get(url);
  if (!page) return null;
  return async (m) => {
    seen.push(m.type === "APPLY_STEP" ? `${m.type}:${m.which}` : m.type);
    return page.deliver(m);
  };
};
const worker = await loadWorker(state);
const jobFor = (n) => (state.local.applying || { jobs: [] }).jobs.find((j) => j.recordId === n);
const settled = (n) =>
  until(() => ["needs-you", "waiting-approval", "confirmed"].includes(jobFor(n)?.state) && jobFor(n), `job ${n} to settle`, 60000);

async function engineAlone(n, file, url) {
  const page = opened[file];
  const before = await page.run(() => location.href);
  forms.set(url, page);
  db.records[n] = { id: n, status: "saved", apply_status: "none" };
  const posting = `https://board.example/posting/${n}`;
  state.local.jobs = [
    ...(state.local.jobs || []),
    {
      key: posting,
      href: posting,
      title: "Software Engineer",
      company: `Firm ${n}`,
      detail: {
        ok: true,
        descriptionText: "Python and Calypso.",
        resume: { ok: true, html: "<p>x</p>", coverletter: "Dear team, I would like to apply." },
        save: { ok: true, id: n },
        apply: { kind: "link", host: new URL(url).hostname, url }
      }
    }
  ];
  const r = await worker.call({ type: "APPLY_JOB", key: posting });
  assert.equal(r.ok, true, r.error);
  const job = await settled(n);
  return { job, page, before };
}

async function filledNotSubmitted({ job, page, before }, host) {
  assert.equal(job.state, "waiting-approval", JSON.stringify(job.need || job.fields?.filter((f) => !f.kept)));
  assert.equal(job.adapter, null, "the engine alone");
  assert.equal(job.mode, "supervised", "no adapter: the person approves");
  if (host) assert.equal(Applying.siteMode({ host, adapter: Applying.adapterFor(host) }), "supervised");
  const answered = job.fields.filter((f) => f.allowed && f.value !== null && f.value !== undefined);
  assert.ok(answered.length >= 5, `filled ${answered.length} fields`);
  assert.deepEqual(answered.filter((f) => !f.kept).map((f) => f.question), [], "every answered field was kept by the page");
  assert.deepEqual(Applying.finalCheck({ fields: job.fields }), [], "the final check passes");
  assert.ok(!seen.includes("APPLY_STEP:submit"), "Submit was never pressed");
  assert.equal(await page.run(() => location.href), before, "the page never left the form");
  const clicks = await page.clicks();
  assert.ok(!clicks.some((c) => /type="submit"|submit/i.test(c)), `no submit clicked: ${clicks}`);
}

try {
  await test("10.6 Vistulo's own form, no adapter: filled, waiting for Approve, not submitted", async () => {
    const url = "https://vistulo.com/apply/7c44f3c2-d714-4b7b-960b-338f0010177f/calypso-developer-2026-08/";
    const run = await engineAlone(1, "vistulo/form", url);
    await filledNotSubmitted(run, "vistulo.com");
    const files = run.job.fields.filter((f) => f.kind === "file" && f.kept);
    assert.ok(files.length >= 1, "the resume was uploaded");
    assert.ok(run.job.fields.some((f) => f.kind === "phone" && f.kept), "the phone, with its dial code, was kept");
    assert.ok(run.job.fields.some((f) => f.source === "generated" && f.kept), "the open Calypso question has a generated answer");
  });

  // Lever has an adapter now (10.1); here it is not loaded, and the engine
  // fills Lever's form by itself.
  await test("10.6 Lever's form with the engine alone (its adapter not loaded): filled, waiting for Approve, not submitted", async () => {
    const url = "https://jobs.lever.co/palantir/ac978161/apply";
    const run = await engineAlone(2, "lever/form", url);
    await filledNotSubmitted(run, null);
    const heard = run.job.fields.find((f) => /how you heard/i.test(f.question));
    assert.ok(heard?.kept, `“how you heard” answered: ${JSON.stringify(heard)}`);
  });
} finally {
  await browser.close();
}

done();
