// What the live Greenhouse and Lever forms showed the form engine had to do,
// on a page built for the tests (fixtures/apply/engine/site-habits.html):
// type as a person does (keydown, input, keyup) and give focus events in a
// tab that is not focused; count a place as kept only once a suggestion is
// picked; wait for an upload that replaces its file box; and treat a
// "Country" combobox beside the phone as the phone's dial code. And what the
// live Workable form showed: read a radio drawn over a hidden native one from
// the ARIA radio around it, and wait for a Submit held disabled. And
// Recruitee's: a phone box that keeps its calling code in its own text.
import assert from "node:assert/strict";
import { startBrowser } from "./browser.mjs";
import { test, done } from "./harness.mjs";

const browser = await startBrowser({ port: 9334 });
const page = await browser.newPage();
const open = async () => {
  await page.goto("/test/fixtures/apply/engine/site-habits.html");
  await page.injectIsolated(["pagecheck.js", "content-apply-kit.js"]);
  return page.deliver({ type: "APPLY_SCAN" });
};
const field = (scan, q) => scan.fields.find((f) => f.question.replace(/[*✱]\s*$/, "").trim() === q);

try {
  await test("8.2 a place looked up on keydown and shown on keyup, in a tab without focus: the suggestion is picked", async () => {
    const scan = await open();
    assert.equal(await page.run(() => document.hasFocus()), false, "the tab has no focus, as a background tab");
    const city = field(scan, "Location (City)");
    assert.equal(city.kind, "location");
    const r = await page.deliver({ type: "APPLY_FILL", fills: [{ id: city.id, value: { city: "Cluj-Napoca", country: "Romania" } }] });
    assert.equal(r.results[0].kept, true, JSON.stringify(r.results[0]));
    assert.equal(await page.run(() => window.__chosen.city), "Cluj-Napoca, CJ, Romania");
    const events = await page.run(() => window.__events);
    assert.deepEqual(events.slice(0, 4), ["focus", "keydown", "input", "keyup"], "typed as a person types");
  });

  await test("8.2 words typed into a place box with no suggestion picked are not a kept place", async () => {
    const scan = await open();
    const city = field(scan, "Location (City)");
    const r = await page.deliver({ type: "APPLY_FILL", fills: [{ id: city.id, value: { city: "Nowhereville", country: "Romania" } }] });
    assert.equal(r.results[0].kept, false);
    assert.match(r.results[0].error, /no suggestion/);
  });

  await test("8.3 an upload that replaces its file box is kept once the progress ends and the name shows", async () => {
    const scan = await open();
    const resume = field(scan, "Resume/CV");
    assert.equal(resume.kind, "file");
    const file = { name: "Anastasia_Popescu_Resume.pdf", type: "application/pdf", base64: Buffer.from("%PDF-1.4 x").toString("base64") };
    const r = await page.deliver({ type: "APPLY_FILL", fills: [{ id: resume.id, value: file }] });
    assert.equal(r.results[0].kept, true, JSON.stringify(r.results[0]));
    assert.equal(await page.run(() => window.__chosen.file), file.name);
  });

  await test("8.2 a Country combobox beside the phone is its dial code: not a question, set by code and country", async () => {
    const scan = await open();
    assert.equal(field(scan, "Country"), undefined, "folded into the phone");
    const phone = field(scan, "Phone");
    assert.equal(phone.kind, "phone");
    const r = await page.deliver({ type: "APPLY_FILL", fills: [{ id: phone.id, value: { code: "+1", number: "416 555 0100", full: "+1 416 555 0100", country: "Canada" } }] });
    assert.equal(r.results[0].kept, true, JSON.stringify(r.results[0]));
    assert.equal(await page.run(() => window.__chosen.country), "Canada +1", "the applicant's country among those sharing +1");
    assert.equal(await page.run(() => document.getElementById("phone").value), "416 555 0100");
  });

  await test("8.2 a phone box that keeps its calling code in its text takes the whole number, and the code is checked there", async () => {
    const scan = await open();
    const mobile = field(scan, "Mobile number");
    assert.deepEqual([mobile?.kind, mobile?.value], ["phone", "+39"]);
    assert.ok(!scan.fields.some((f) => /calling code/.test(f.question)), "its country picker is not a question");
    const r = await page.deliver({ type: "APPLY_FILL", fills: [{ id: mobile.id, value: { code: "+40", number: "711 222 333", full: "+40 711 222 333", country: "Romania" } }] });
    assert.equal(r.results[0].kept, true, JSON.stringify(r.results[0]));
    assert.equal(await page.run(() => document.getElementById("mobile").value), "+40 711 222 333");
    assert.equal(await page.run(() => document.getElementById("mobile-country").getAttribute("aria-label")), "Select country calling code: Romania");
  });

  await test("8.2 a radio drawn over a hidden native one is read from the ARIA radio around it", async () => {
    const scan = await open();
    const eligible = field(scan, "Are you eligible to work in the EU?");
    assert.deepEqual([eligible.kind, eligible.options], ["radio", ["YES", "NO"]]);
    const r = await page.deliver({ type: "APPLY_FILL", fills: [{ id: eligible.id, value: "YES" }] });
    assert.equal(r.results[0].kept, true, JSON.stringify(r.results[0]));
    assert.equal(r.results[0].shown, "YES");
    assert.deepEqual(await page.run(() => [window.__chosen.eligible, document.querySelector('[name="eligible"]').checked]), ["true", false], "the page holds YES; its native radio was unticked again");
  });

  await test("8.2 nothing was submitted", async () => {
    assert.ok(!(await page.clicks()).some((c) => /type="submit"/.test(c)));
  });

  // Last: this one presses Submit, into a handler that stops it.
  await test("8.1 a Submit held disabled for a moment is waited for, by the reading and by the press", async () => {
    await open();
    const hold = () =>
      page.run(() => {
        const b = document.querySelector('button[type="submit"]');
        b.disabled = true;
        setTimeout(() => (b.disabled = false), 700);
      });
    await hold();
    const scan = await page.deliver({ type: "APPLY_SCAN" });
    assert.equal(scan.steps.submit?.text, "Submit application");
    await page.run(() => {
      window.__submits = 0;
      document.addEventListener("submit", (e) => { window.__submits++; e.preventDefault(); }, true);
    });
    await hold();
    const step = await page.deliver({ type: "APPLY_STEP", which: "submit" });
    assert.equal(step.pressed, true, step.error);
    assert.equal(await page.run(() => window.__submits), 1);
  });
  for (const p of page.problems) console.log(`     page: ${p}`);
} finally {
  await browser.close();
}

done();
