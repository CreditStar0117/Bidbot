// The Greenhouse and Lever adapters (task 10.1) on the pages saved from those
// sites (test/fixtures/apply/greenhouse, lever): each form read with its
// adapter, submit pressed once on the saved form and the confirmation page
// recognised, a closed posting recognised; each adapter loaded on its hosts,
// and those sites starting automatic.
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

  await test("10.1 nothing was sent anywhere but the test server", () => {
    assert.deepEqual(outside.filter((r) => !/^GET /.test(r)), [], "no form or upload left the machine");
  });
} finally {
  await browser.close();
}

// ---- where the adapters load, and what they change ------------------------------------

await test("10.1 each adapter is loaded on its hosts after the kit, and the worker injects it", () => {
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

await test("10.1 Greenhouse and Lever start automatic; an employer's own form stays supervised", () => {
  const mode = (host) => Applying.siteMode({ host, adapter: Applying.adapterFor(host)?.name || null, sites: {} });
  for (const host of ["job-boards.greenhouse.io", "boards.greenhouse.io", "job-boards.eu.greenhouse.io", "jobs.lever.co", "jobs.eu.lever.co"]) {
    assert.equal(mode(host), "automatic", host);
  }
  assert.equal(mode("vistulo.com"), "supervised");
  assert.equal(mode("my.greenhouse.io"), "supervised", "Greenhouse's sign-in site is not a form");
  assert.equal(Applying.siteMode({ host: "jobs.lever.co", adapter: "lever", sites: { "jobs.lever.co": { mode: "supervised" } } }), "supervised", "the person's choice wins");
});

done();
