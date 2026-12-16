// The site adapters on the pages saved from their sites
// (test/fixtures/apply/<site>): Greenhouse and Lever (task 10.1), Ashby and
// Workable (10.2), Teamtailor and Recruitee (10.3). Each form read with its
// adapter, submit pressed once on the saved form and the confirmation
// recognised, a closed posting recognised; each adapter loaded on its hosts,
// and those sites starting automatic. Ashby's, Workable's and Recruitee's
// confirmations show only after a real application, so those pages are built
// from each site's own page code and words; Teamtailor's was not seen.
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

const KIT = ["pagecheck.js", "applylink.js", "content-apply-kit.js"];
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

  // ---- Teamtailor ----------------------------------------------------------------

  await test("10.3 Teamtailor: the saved form is read with its adapter; the \"Required\" said to screen readers is the \"*\" it stands beside", async () => {
    const scan = await open("teamtailor/form", "apply-teamtailor.js");
    assert.equal(scan.adapter, "teamtailor");
    assert.equal(scan.situation, null);
    const questions = scan.fields.map((f) => f.question);
    assert.ok(!questions.some((q) => /required/i.test(q)), `no question says "Required": ${questions}`);
    const remote = scan.fields.find((f) => /full remote work model/.test(f.question));
    assert.deepEqual([remote?.question, remote?.kind, remote?.required, remote?.options], ["Are you open to working under a full remote work model?", "radio", true, ["Yes", "No"]]);
    const consent = scan.fields.find((f) => f.kind === "checkbox");
    assert.match(consent?.question || "", /^By submitting this application, I agree/);
    assert.equal(consent.required, true);
    assert.equal(scan.fields.find((f) => /Locations/.test(f.question))?.kind, "checkboxes");
    assert.equal(scan.fields.find((f) => f.kind === "phone")?.widget, "intl-tel-input");
    assert.deepEqual(scan.fields.filter((f) => f.kind === "file").map((f) => f.question), ["Upload resume", "Additional files"]);
    assert.equal(scan.steps.submit?.text, "Submit application");
  });

  await test("10.3 Teamtailor: the saved form's text fields, a radio, a checkbox group, a number, the consent and the resume are filled and kept", async () => {
    const scan = await open("teamtailor/form", "apply-teamtailor.js");
    const byQ = (re) => scan.fields.find((f) => re.test(f.question));
    const fills = [
      { id: byQ(/^First name$/).id, value: "Anastasia" },
      { id: byQ(/^Last name$/).id, value: "Popescu" },
      { id: byQ(/^Email$/).id, value: "anastasia.p@mail.example" },
      { id: byQ(/full remote work model/).id, value: "Yes" },
      { id: byQ(/^Locations$/).id, value: ["Sofia - Bulgaria"] },
      { id: byQ(/salary expectations/).id, value: "91000" },
      { id: byQ(/^By submitting/).id, value: true },
      { id: byQ(/^Upload resume$/).id, value: pdf("Anastasia_Popescu_Resume.pdf") }
    ];
    const r = await page.deliver({ type: "APPLY_FILL", fills });
    assert.deepEqual(r.results.filter((x) => !x.kept), [], "every value kept");
  });

  await test("10.3 Teamtailor: submit is pressed once on the saved form", async () => {
    await open("teamtailor/form", "apply-teamtailor.js");
    await holdSubmits();
    const step = await page.deliver({ type: "APPLY_STEP", which: "submit" });
    assert.equal(step.pressed, true, step.error);
    assert.equal(await page.run(() => window.__submits), 1, "the form was submitted once");
  });

  await test("10.3 Teamtailor: the posting's Apply leads to the form's own page, not the overlay", async () => {
    const scan = await open("teamtailor/posting", "apply-teamtailor.js");
    assert.equal(scan.hasForm, false);
    const found = await page.deliver({ type: "FIND_APPLY" });
    assert.deepEqual([found.kind, found.url], ["link", "https://windsorai.teamtailor.com/jobs/8436730-backend-engineer/applications/new"]);
    await open("teamtailor/posting");
    assert.equal((await page.deliver({ type: "FIND_APPLY" })).kind, "board", "without the adapter its button is pressed");
  });

  await test("10.3 Teamtailor: a closed posting and one that no longer exists read as closed", async () => {
    const closed = await open("teamtailor/closed", "apply-teamtailor.js");
    assert.equal(closed.situation?.kind, "closed");
    assert.match(closed.situation.reason, /This position is no longer active/);
    assert.equal((await open("teamtailor/gone")).situation, null, "the engine alone takes it for an ordinary page");
    const gone = await open("teamtailor/gone", "apply-teamtailor.js");
    assert.equal(gone.situation?.kind, "closed");
    assert.match(gone.situation.reason, /no longer exists \(Teamtailor: "The page you were looking for doesn't exist\."\)/);
  });

  // ---- Recruitee -----------------------------------------------------------------

  await test("10.3 Recruitee: the saved form is read with its adapter", async () => {
    const scan = await open("recruitee/form", "apply-recruitee.js");
    assert.equal(scan.adapter, "recruitee");
    assert.equal(scan.situation, null);
    assert.deepEqual(
      scan.fields.slice(0, 3).map((f) => [f.question, f.kind, f.required]),
      [
        ["Full name", "text", true],
        ["Email address", "email", true],
        ["Phone number", "phone", true]
      ]
    );
    assert.deepEqual(scan.fields.filter((f) => f.kind === "file").map((f) => [f.question, f.required]), [
      ["Photo", false],
      ["CV or resume", true],
      ["Cover letter", false]
    ]);
    assert.equal(scan.fields.find((f) => /Salary/.test(f.question))?.kind, "number");
    assert.equal(scan.steps.submit?.text, "Send");
  });

  await test("10.3 Recruitee: a question answered by video is one question, the person's; the recorder's own boxes are left alone", async () => {
    const alone = await open("recruitee/form-video");
    assert.ok(alone.fields.filter((f) => f.kind === "file").length > 2, "the engine alone takes the recorder's boxes for questions");
    const scan = await open("recruitee/form-video", "apply-recruitee.js");
    const files = scan.fields.filter((f) => f.kind === "file");
    assert.deepEqual(files.map((f) => f.widget), [null, "video"], "the CV, then the video question");
    assert.match(files[1].question, /^To help us get to know you better, share the following in a short video/);
    assert.equal(files[1].required, true);
    assert.equal(scan.fields.find((f) => f.kind === "radio")?.question, "Do you have experience working at an agency or for an external client?");
  });

  await test("10.3 Recruitee: the saved form's text fields and the CV are filled and kept", async () => {
    const scan = await open("recruitee/form", "apply-recruitee.js");
    const byQ = (re) => scan.fields.find((f) => re.test(f.question));
    const fills = [
      { id: byQ(/^Full name$/).id, value: "Anastasia Popescu" },
      { id: byQ(/^Email address$/).id, value: "anastasia.p@mail.example" },
      { id: byQ(/Visa sponsorship/).id, value: "No" },
      { id: byQ(/Salary/).id, value: "91000" },
      { id: byQ(/^CV or resume$/).id, value: pdf("Anastasia_Popescu_Resume.pdf") }
    ];
    const r = await page.deliver({ type: "APPLY_FILL", fills });
    assert.deepEqual(r.results.filter((x) => !x.kept), [], "every value kept");
  });

  await test("10.3 Recruitee: submit is pressed once on the saved form, and the success tab is recognised whatever its words", async () => {
    await open("recruitee/form", "apply-recruitee.js");
    await holdSubmits();
    const step = await page.deliver({ type: "APPLY_STEP", which: "submit" });
    assert.equal(step.pressed, true, step.error);
    assert.equal(await page.run(() => window.__submits), 1, "the form was submitted once");
    await open("recruitee/confirmation");
    assert.match((await page.deliver({ type: "APPLY_CHECK" })).confirmation || "", /application has been successfully submitted/i, "Recruitee's own words, read by the engine");
    await open("recruitee/confirmation", "apply-recruitee.js");
    await page.run(() => {
      const tab = document.querySelector('[id$="-content-offer-application-success"]');
      tab.querySelector("h1, h2, h3").textContent = "Grazie!";
      tab.querySelector("p").textContent = "We will be in touch.";
    });
    const check = await page.deliver({ type: "APPLY_CHECK" });
    assert.match(check.confirmation || "", /^Grazie! We will be in touch/, "the employer's own words, in Recruitee's success tab");
    assert.equal(check.situation, null);
  });

  await test("10.3 Recruitee: an application already on file is turned away, and its thanks are no confirmation", async () => {
    for (const adapter of [undefined, "apply-recruitee.js"]) {
      const scan = await open("recruitee/applied-before", adapter);
      assert.equal(scan.situation?.kind, "already-applied", adapter || "the engine alone");
      assert.equal(scan.confirmation, null, `${adapter || "the engine alone"}: "Thank you for your interest" here is not a confirmation`);
    }
    assert.match((await open("recruitee/applied-before", "apply-recruitee.js")).situation.reason, /^You've already applied for this job$/);
  });

  await test("10.3 Recruitee: the posting's hidden form is not the form; its Apply leads to the form's own page", async () => {
    const scan = await open("recruitee/posting", "apply-recruitee.js");
    assert.equal(scan.hasForm, false, "the form in the hidden tab is not the page's form");
    assert.equal(scan.fields.length, 0);
    const found = await page.deliver({ type: "FIND_APPLY" });
    assert.deepEqual([found.kind, found.url], ["link", "https://miaplatform.recruitee.com/o/software-engineer-4/c/new"]);
  });

  await test("10.3 Recruitee: a posting that is gone (\"We couldn't find this job\") reads as closed", async () => {
    const scan = await open("recruitee/closed");
    assert.equal(scan.situation?.kind, "closed");
    assert.match(scan.situation.reason, /We couldn.t find this job/);
  });

  await test("10.1 10.2 10.3 nothing was sent anywhere but the test server", () => {
    assert.deepEqual(outside.filter((r) => !/^GET /.test(r)), [], "no form or upload left the machine");
  });
} finally {
  await browser.close();
}

// ---- where the adapters load, and what they change ------------------------------------

await test("10.1 10.2 10.3 each adapter is loaded on its hosts after the kit, and the worker injects it", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
  for (const a of Applying.ADAPTERS) {
    assert.ok(fs.existsSync(path.join(EXT, a.file)), `${a.file} exists`);
    for (const host of a.hosts) {
      // A site on its own host, or on each company's subdomain of it.
      const match = [`https://${host}/*`, `https://*.${host}/*`].find((m) => manifest.content_scripts.some((c) => c.matches.includes(m)));
      const entry = manifest.content_scripts.find((c) => c.matches.includes(match));
      assert.ok(entry, `a content script runs on ${host}`);
      assert.deepEqual(entry.js, ["pagecheck.js", "applylink.js", "content-apply-kit.js", a.file], `${host}: the Apply finder and the kit, then ${a.file}`);
      assert.equal(entry.all_frames, true, `${host}: embedded forms too`);
      assert.ok(manifest.host_permissions.includes(match), `${host} may be read`);
      assert.equal(Applying.adapterFor(host)?.file, a.file);
    }
  }
});

await test("10.1 10.2 10.3 Greenhouse, Lever, Ashby, Workable, Teamtailor and Recruitee start automatic; SmartRecruiters and an employer's own form stay supervised", () => {
  const mode = (host) => Applying.siteMode({ host, adapter: Applying.adapterFor(host)?.name || null, sites: {} });
  for (const host of [
    "job-boards.greenhouse.io",
    "boards.greenhouse.io",
    "job-boards.eu.greenhouse.io",
    "jobs.lever.co",
    "jobs.eu.lever.co",
    "jobs.ashbyhq.com",
    "apply.workable.com",
    "windsorai.teamtailor.com",
    "miaplatform.recruitee.com"
  ]) {
    assert.equal(mode(host), "automatic", host);
  }
  assert.equal(mode("jobs.smartrecruiters.com"), "supervised", "no adapter: its form has not been seen");
  assert.equal(mode("jobs.workable.com"), "supervised", "Workable's job search is not a form");
  assert.equal(mode("vistulo.com"), "supervised");
  assert.equal(mode("my.greenhouse.io"), "supervised", "Greenhouse's sign-in site is not a form");
  assert.equal(mode("teamtailor.example"), "supervised", "only Teamtailor's own hosts");
  assert.equal(mode("notrecruitee.com"), "supervised", "a host that only ends in the same letters is not Recruitee's");
  assert.equal(Applying.siteMode({ host: "jobs.lever.co", adapter: "lever", sites: { "jobs.lever.co": { mode: "supervised" } } }), "supervised", "the person's choice wins");
});

done();
