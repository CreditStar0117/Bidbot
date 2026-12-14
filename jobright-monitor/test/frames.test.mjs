// In headless Chrome: a form embedded in an employer's iframe is read and
// filled inside its own frame (task 8.4), and the consent boxes are set as the
// profile allows (task 11.6). Both fixtures are built for the tests.
import assert from "node:assert/strict";
import { startBrowser } from "./browser.mjs";
import { test, done, applicantDetails } from "./harness.mjs";
import * as Answers from "../answers.js";
import * as Applicant from "../applicant.js";

const browser = await startBrowser({ port: 9334 });
const profile = { ...Applicant.APPLY_DEFAULTS, ...applicantDetails, apLinkedIn: "https://linkedin.com/in/anastasia-p" };
const ctx = (prefs = {}) => ({
  details: Applicant.detailsOf(profile),
  preferences: { ...Applicant.preferencesOf(profile), ...prefs },
  answers: [],
  facts: null,
  mode: "automatic",
  region: "EU",
  now: new Date(2026, 11, 14),
  coverText: "",
  generated: {}
});
const pdf = { name: "Anastasia_Popescu_Resume.pdf", type: "application/pdf", base64: Buffer.from("%PDF-1.4 the resume").toString("base64") };

// The fills the worker would send for a scan.
function fillsFor(scan, c) {
  const out = [];
  for (const f of scan.fields) {
    const a = Answers.answerField(f, c);
    if (!a.allowed || a.value === null || a.value === undefined) continue;
    out.push({ id: f.id, value: f.kind === "file" ? pdf : a.value });
  }
  return out;
}

try {
  const page = await browser.newPage("/test/fixtures/apply/embedded/careers.html");

  await test("8.4 the employer's page holds no application form of its own", async () => {
    await page.injectIsolated(["pagecheck.js", "content-apply-kit.js"]);
    const top = await page.deliver({ type: "APPLY_SCAN" });
    assert.equal(top.ok, true, top.error);
    assert.equal(top.hasFile, false);
    assert.ok(!top.fields.some((f) => /first name|last name/i.test(f.question)), "no name fields on the careers page");
  });

  await test("8.4 the embedded Greenhouse form is filled inside its frame, and its confirmation read there", async () => {
    const frame = await page.injectIsolated(["pagecheck.js", "content-apply-kit.js"], { frame: (u) => u.includes("greenhouse-form") });
    assert.match(frame.url, /greenhouse-form\.html$/);
    const scan = await page.deliver({ type: "APPLY_SCAN" });
    assert.equal(scan.frame, "child");
    assert.deepEqual(scan.fields.map((f) => [f.question, f.kind, f.required]), [
      ["First Name", "text", true],
      ["Last Name", "text", true],
      ["Email", "email", true],
      ["Phone", "phone", false],
      ["Resume/CV", "file", true],
      ["LinkedIn Profile", "text", false]
    ]);

    const filled = await page.deliver({ type: "APPLY_FILL", fills: fillsFor(scan, ctx()) });
    assert.equal(filled.ok, true, filled.error);
    assert.ok(filled.results.every((r) => r.kept), JSON.stringify(filled.results));
    const pressed = await page.deliver({ type: "APPLY_STEP", which: "submit" });
    assert.equal(pressed.pressed, true);
    const check = await page.deliver({ type: "APPLY_CHECK" });
    assert.match(check.confirmation, /thank you for applying/i);

    const received = JSON.parse(await page.evalIn(page.world, 'document.getElementById("received").textContent'));
    assert.deepEqual(received, {
      first: "Anastasia",
      last: "Popescu",
      email: "anastasia.p@mail.example",
      phone: "+40 711 222 333",
      linkedin: "https://linkedin.com/in/anastasia-p",
      resume: { name: "Anastasia_Popescu_Resume.pdf", type: "application/pdf", text: "%PDF-1.4 the resume" }
    });
    assert.equal(await page.run(() => document.getElementById("nl").value), "", "the careers page's own box is untouched");
  });

  const boxes = async (p) => p.evalIn(p.world, '["c1","c2","c3","c4","c5"].map((id) => document.getElementById(id).checked)');

  await test("11.6 consents: processing ticked, marketing and talent pool off, attestation left alone", async () => {
    const p = await browser.newPage("/test/fixtures/apply/consents/consents.html");
    await p.injectIsolated(["pagecheck.js", "content-apply-kit.js"]);
    const scan = await p.deliver({ type: "APPLY_SCAN" });
    const c = ctx();
    const intents = scan.fields.filter((f) => f.kind === "checkbox").map((f) => Answers.answerField(f, c));
    assert.deepEqual(intents.map((a) => a.intent), ["consent_processing", "consent_marketing", "consent_talent_pool", "attestation", "consent_processing"]);
    assert.equal(intents[3].allowed, false, "the attestation is not BidBot's to tick");
    const filled = await p.deliver({ type: "APPLY_FILL", fills: fillsFor(scan, c).filter((f) => f.id !== scan.fields[0].id) });
    assert.ok(filled.results.every((r) => r.kept));
    assert.deepEqual(await boxes(p), [true, false, false, false, true], "the pre-ticked marketing box was unticked");
  });

  await test("11.6 consents: each optional box ticked once the profile allows it", async () => {
    const p = await browser.newPage("/test/fixtures/apply/consents/consents.html");
    await p.injectIsolated(["pagecheck.js", "content-apply-kit.js"]);
    const scan = await p.deliver({ type: "APPLY_SCAN" });
    const c = ctx({ consentMarketing: true, consentTalentPool: true, attestation: true });
    await p.deliver({ type: "APPLY_FILL", fills: fillsFor(scan, c).filter((f) => f.id !== scan.fields[0].id) });
    assert.deepEqual(await boxes(p), [true, true, true, true, true]);
  });
} finally {
  await browser.close();
}

done();
