// The site adapters on the pages saved from their sites
// (test/fixtures/apply/<site>): Greenhouse and Lever (task 10.1), Ashby and
// Workable (10.2). Each form read with its adapter, submit pressed once on the
// saved form and the confirmation recognised, a closed posting recognised;
// each adapter loaded on its hosts, and those sites starting automatic.
// Ashby's and Workable's confirmations show only after a real application, so
// those two pages are built from each site's own page code and words.
//
// The saved pages have no scripts, so their React and jQuery widgets do not
// work here: filling them is checked on the live forms by test/live-ats.mjs,
// which never submits. Nothing leaves this machine: every request that is
// not to the local test server is failed, and a submitted form goes nowhere.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as Applying from "../applying.js";
import { startBrowser } from "./browser.mjs";
import { test, done, EXT } from "./harness.mjs";

const SAVED = "/test/fixtures/apply";
const browser = await startBrowser({ port: 9334 });
const page = await browser.newPage();
const outside = [];
page.on("Fetch.requestPaused", (p) => {
  const url = p.request.url;
  if (url.startsWith(browser.origin) || /^(data|blob|about):/.test(url)) {
    page.cdp("Fetch.continueRequest", { requestId: p.requestId });
  } else {
    outside.push(`${p.request.method} ${url}`);
    page.cdp("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" });
  }
});
await page.cdp("Fetch.enable", { patterns: [{ urlPattern: "*" }] });

const KIT = ["pagecheck.js", "content-apply-kit.js"];
async function open(file, adapter) {
  await page.goto(`${SAVED}/${file}.html`);
  await page.injectIsolated(adapter ? [...KIT, adapter] : KIT);
  return page.deliver({ type: "APPLY_SCAN" });
}
const plain = (q) => q.replace(/[*✱]\s*$/, "").trim();
const pdf = (name) => ({ name, type: "application/pdf", base64: Buffer.from(`%PDF-1.4 ${name}`).toString("base64") });

// The form's own submission, in the page: counted and stopped. The saved
// page's required dropdowns stay empty without Greenhouse's scripts, so
// Chrome's own form validation is switched off to see the press itself; on
// the site, the final check holds submit until every required field is kept.
const holdSubmits = () =>
  page.run(() => {
    for (const form of document.forms) form.noValidate = true;
    window.__submits = 0;
    document.addEventListener(
      "submit",
      (e) => {
        window.__submits++;
        e.preventDefault();
      },
      true
    );
  });

try {
  // ---- Greenhouse ----------------------------------------------------------------

  await test("10.1 Greenhouse: the saved form is read with its adapter; the Country beside the phone is part of the phone", async () => {
    const scan = await open("greenhouse/form", "apply-greenhouse.js");
    assert.equal(scan.adapter, "greenhouse");
    assert.equal(scan.situation, null);
    const questions = scan.fields.map((f) => plain(f.question));
    assert.ok(!questions.includes("Country"), `the dial-code picker is not a question: ${questions}`);
    assert.equal(scan.fields.find((f) => plain(f.question) === "Phone")?.kind, "phone");
    assert.deepEqual(scan.fields.filter((f) => f.kind === "file").map((f) => plain(f.question)), ["Resume/CV", "Cover Letter"]);
    assert.equal(scan.steps.submit?.text, "Submit application");
  });

  await test("10.1 Greenhouse: the saved form's text fields and both files are filled and kept", async () => {
    const scan = await open("greenhouse/form", "apply-greenhouse.js");
    const byQ = (q) => scan.fields.find((f) => plain(f.question) === q);
    const fills = [
      { id: byQ("First Name").id, value: "Anastasia" },
      { id: byQ("Last Name").id, value: "Popescu" },
      { id: byQ("Email").id, value: "anastasia.p@mail.example" },
      { id: byQ("LinkedIn Profile").id, value: "https://www.linkedin.com/in/example-applicant" },
      { id: byQ("Resume/CV").id, value: pdf("Anastasia_Popescu_Resume.pdf") },
      { id: byQ("Cover Letter").id, value: pdf("Anastasia_Popescu_Cover_Letter.pdf") }
    ];
    const r = await page.deliver({ type: "APPLY_FILL", fills });
    assert.deepEqual(r.results.filter((x) => !x.kept), [], "every value kept");
  });

  await test("10.1 Greenhouse: submit is pressed once on the saved form, and the saved confirmation is recognised", async () => {
    await open("greenhouse/form", "apply-greenhouse.js");
    await holdSubmits();
    const step = await page.deliver({ type: "APPLY_STEP", which: "submit" });
    assert.equal(step.pressed, true, step.error);
    assert.equal(await page.run(() => window.__submits), 1, "the form was submitted once");
    await open("greenhouse/confirmation", "apply-greenhouse.js");
    const check = await page.deliver({ type: "APPLY_CHECK" });
    assert.match(check.confirmation || "", /thank you for applying/i);
    assert.equal(check.situation, null);
  });

  await test("10.1 Greenhouse: a closed posting (back on the board with error=true) reads as closed, by the adapter", async () => {
    const without = await open("greenhouse/closed");
    assert.equal(without.situation, null, "the page itself no longer says so");
    const scan = await open("greenhouse/closed", "apply-greenhouse.js");
    assert.equal(scan.situation?.kind, "closed");
    assert.match(scan.situation.reason, /Greenhouse went back to the job board/);
  });

  // ---- Lever ---------------------------------------------------------------------

  await test("10.1 Lever: the saved form is read with its adapter; Current location is Lever's own box", async () => {
    const scan = await open("lever/form", "apply-lever.js");
    assert.equal(scan.adapter, "lever");
    assert.equal(scan.situation, null, "the invisible hCaptcha is not a stop");
    const location = scan.fields.find((f) => /current location/i.test(f.question));
    assert.deepEqual([location?.kind, location?.widget], ["location", "lever-location"]);
    assert.ok(!scan.fields.some((f) => /analyzing resume|no location found/i.test(f.question)), "no hidden status text in a question");
    assert.equal(plain(scan.fields.find((f) => f.kind === "file").question), "Resume/CV", "the button's words are not the question");
    assert.equal(scan.steps.submit?.text, "Submit application");
  });

  await test("10.1 Lever: a location with no suggestion from Lever is not kept", async () => {
    const scan = await open("lever/form", "apply-lever.js");
    const location = scan.fields.find((f) => f.widget === "lever-location");
    const r = await page.deliver({ type: "APPLY_FILL", fills: [{ id: location.id, value: { city: "Cluj-Napoca", country: "Romania" } }] });
    assert.equal(r.results[0].kept, false);
    assert.match(r.results[0].error, /no suggestion/);
  });

  await test("10.1 Lever: submit is pressed once on the saved form, and the saved confirmation is recognised", async () => {
    await open("lever/form", "apply-lever.js");
    const before = (await page.clicks()).length;
    const step = await page.deliver({ type: "APPLY_STEP", which: "submit" });
    assert.equal(step.pressed, true, step.error);
    const clicks = (await page.clicks()).slice(before);
    assert.equal(clicks.filter((c) => /btn-submit/.test(c)).length, 1, `pressed once: ${clicks}`);
    await open("lever/confirmation", "apply-lever.js");
    const check = await page.deliver({ type: "APPLY_CHECK" });
    assert.match(check.confirmation || "", /application submitted/i);
  });

  await test("10.1 Lever: a posting that is gone reads as closed", async () => {
    const scan = await open("lever/closed", "apply-lever.js");
    assert.equal(scan.situation?.kind, "closed");
  });

  // ---- Ashby ---------------------------------------------------------------------

  await test("10.2 Ashby: the saved form is read with its adapter: the autofill box left alone, each question in its own words, a checkbox group one question", async () => {
    const alone = await open("ashby/form");
    assert.equal(alone.fields.filter((f) => f.kind === "file").length, 2, "the engine alone takes the autofill box for a question");
    const scan = await open("ashby/form", "apply-ashby.js");
    assert.equal(scan.adapter, "ashby");
    assert.equal(scan.situation, null, "the invisible reCAPTCHA is not a stop");
    assert.deepEqual(scan.fields.filter((f) => f.kind === "file").map((f) => plain(f.question)), ["Resume"]);
    const questions = scan.fields.map((f) => f.question);
    assert.ok(!questions.some((q) => /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(q)), `no question is an id: ${questions}`);
    const location = scan.fields.find((f) => f.kind === "location");
    assert.equal(location?.question, "Which country do you intend to work from?", "its label, not the hint under it");
    const years = scan.fields.find((f) => /years of experience do you have managing/.test(f.question));
    assert.deepEqual([years?.kind, years?.options], ["radio", ["0-1 year", "2-3 years", "4+ years"]]);
    const ethnicity = scan.fields.find((f) => /ethnicity/i.test(f.question));
    assert.equal(ethnicity?.kind, "checkboxes");
    assert.ok(ethnicity.options.includes("Asian or Asian American") && ethnicity.options.includes("I prefer not to answer"));
    assert.ok(!questions.includes("White"), "an option is not a question");
    assert.equal(scan.steps.submit?.text, "Submit Application");
  });

  await test("10.2 Ashby: the saved form's text fields, a radio, a checkbox group and the resume are filled and kept", async () => {
    const scan = await open("ashby/form", "apply-ashby.js");
    const byQ = (re) => scan.fields.find((f) => re.test(f.question));
    const fills = [
      { id: byQ(/^Name/).id, value: "Anastasia Popescu" },
      { id: byQ(/^Email/).id, value: "anastasia.p@mail.example" },
      { id: byQ(/^LinkedIn/).id, value: "https://www.linkedin.com/in/example-applicant" },
      { id: byQ(/managing a team/).id, value: "4+ years" },
      { id: byQ(/ethnicity/i).id, value: ["I prefer not to answer"] },
      { id: scan.fields.find((f) => f.kind === "file").id, value: pdf("Anastasia_Popescu_Resume.pdf") }
    ];
    const r = await page.deliver({ type: "APPLY_FILL", fills });
    assert.deepEqual(r.results.filter((x) => !x.kept), [], "every value kept");
  });

  await test("10.2 Ashby: submit is pressed once on the saved form, and Ashby's success box is recognised whatever its words", async () => {
    await open("ashby/form", "apply-ashby.js");
    await page.run(() => {
      window.__pressed = 0;
      document.querySelector(".ashby-application-form-submit-button").addEventListener("click", () => window.__pressed++);
    });
    const step = await page.deliver({ type: "APPLY_STEP", which: "submit" });
    assert.equal(step.pressed, true, step.error);
    assert.equal(await page.run(() => window.__pressed), 1, "Ashby's submit button, pressed once");
    await open("ashby/confirmation");
    assert.equal((await page.deliver({ type: "APPLY_CHECK" })).confirmation, null, "the employer's words alone say nothing");
    await open("ashby/confirmation", "apply-ashby.js");
    const check = await page.deliver({ type: "APPLY_CHECK" });
    assert.match(check.confirmation || "", /^Success We have your details/);
  });

  await test("10.2 Ashby: a posting that is gone reads as closed", async () => {
    const scan = await open("ashby/closed", "apply-ashby.js");
    assert.equal(scan.situation?.kind, "closed");
  });

  // ---- Workable ------------------------------------------------------------------

  await test("10.2 Workable: the saved form is read with its adapter; the file button's words are not the question", async () => {
    const scan = await open("workable/form", "apply-workable.js");
    assert.equal(scan.adapter, "workable");
    assert.equal(scan.situation, null);
    assert.deepEqual(scan.fields.filter((f) => f.kind === "file").map((f) => plain(f.question)), ["Resume"]);
    assert.deepEqual(scan.fields.find((f) => /eligible to work/.test(f.question))?.options, ["YES", "NO"]);
    assert.equal(scan.fields.find((f) => f.kind === "phone")?.widget, "intl-tel-input");
    assert.equal(scan.fields.find((f) => /notice period/i.test(f.question))?.kind, "dropdown");
    assert.equal(scan.steps.submit?.text, "Submit application");
  });

  await test("10.2 Workable: the saved form's text fields and the resume are filled and kept", async () => {
    const scan = await open("workable/form", "apply-workable.js");
    const byQ = (q) => scan.fields.find((f) => plain(f.question) === q);
    const fills = [
      { id: byQ("First name").id, value: "Anastasia" },
      { id: byQ("Last name").id, value: "Popescu" },
      { id: byQ("Email").id, value: "anastasia.p@mail.example" },
      { id: byQ("Linkedin").id, value: "https://www.linkedin.com/in/example-applicant" },
      { id: byQ("Resume").id, value: pdf("Anastasia_Popescu_Resume.pdf") }
    ];
    const r = await page.deliver({ type: "APPLY_FILL", fills });
    assert.deepEqual(r.results.filter((x) => !x.kept), [], "every value kept");
  });

  await test("10.2 Workable: submit is pressed once on the saved form, and Workable's words after submitting are recognised", async () => {
    await open("workable/form", "apply-workable.js");
    await holdSubmits();
    const step = await page.deliver({ type: "APPLY_STEP", which: "submit" });
    assert.equal(step.pressed, true, step.error);
    assert.equal(await page.run(() => window.__submits), 1, "the form was submitted once");
    await open("workable/confirmation", "apply-workable.js");
    const check = await page.deliver({ type: "APPLY_CHECK" });
    assert.match(check.confirmation || "", /your application has been submitted successfully/i);
  });

  await test("10.2 Workable: a closed posting (back on the job list with not_found=true) reads as closed, by the adapter", async () => {
    const alone = await open("workable/closed");
    assert.equal(alone.situation, null, "the page itself does not say so");
    const scan = await open("workable/closed", "apply-workable.js");
    assert.equal(scan.situation?.kind, "closed");
    assert.match(scan.situation.reason, /Workable went back to the job list/);
  });

  await test("10.1 10.2 nothing was sent anywhere but the test server", () => {
    assert.deepEqual(outside.filter((r) => !/^GET /.test(r)), [], "no form or upload left the machine");
  });
} finally {
  await browser.close();
}

// ---- where the adapters load, and what they change ------------------------------------

await test("10.1 10.2 each adapter is loaded on its hosts after the kit, and the worker injects it", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
  for (const a of Applying.ADAPTERS) {
    assert.ok(fs.existsSync(path.join(EXT, a.file)), `${a.file} exists`);
    for (const host of a.hosts) {
      const entry = manifest.content_scripts.find((c) => c.matches.includes(`https://${host}/*`));
      assert.ok(entry, `a content script runs on ${host}`);
      assert.deepEqual(entry.js, ["pagecheck.js", "content-apply-kit.js", a.file], `${host}: the kit, then ${a.file}`);
      assert.equal(entry.all_frames, true, `${host}: embedded forms too`);
      assert.ok(manifest.host_permissions.includes(`https://${host}/*`), `${host} may be read`);
      assert.equal(Applying.adapterFor(host)?.file, a.file);
    }
  }
});

await test("10.1 10.2 Greenhouse, Lever, Ashby and Workable start automatic; SmartRecruiters and an employer's own form stay supervised", () => {
  const mode = (host) => Applying.siteMode({ host, adapter: Applying.adapterFor(host)?.name || null, sites: {} });
  for (const host of ["job-boards.greenhouse.io", "boards.greenhouse.io", "job-boards.eu.greenhouse.io", "jobs.lever.co", "jobs.eu.lever.co", "jobs.ashbyhq.com", "apply.workable.com"]) {
    assert.equal(mode(host), "automatic", host);
  }
  assert.equal(mode("jobs.smartrecruiters.com"), "supervised", "no adapter: its form has not been seen");
  assert.equal(mode("jobs.workable.com"), "supervised", "Workable's job search is not a form");
  assert.equal(mode("vistulo.com"), "supervised");
  assert.equal(mode("my.greenhouse.io"), "supervised", "Greenhouse's sign-in site is not a form");
  assert.equal(Applying.siteMode({ host: "jobs.lever.co", adapter: "lever", sites: { "jobs.lever.co": { mode: "supervised" } } }), "supervised", "the person's choice wins");
});

done();
