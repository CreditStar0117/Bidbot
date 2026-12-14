// The form engine reading a form (task 8.1): one fixture with every field
// kind yields the right question, kind and required flag for each field, its
// step buttons, its validation messages, and nothing outside the form.
import assert from "node:assert/strict";
import { startBrowser } from "./browser.mjs";
import { test, done } from "./harness.mjs";

const browser = await startBrowser({ port: 9334 });

// [question, kind, required, extra]
const EXPECTED = [
  ["First name", "text", true],
  ["Last name", "text", true],
  ["Email address", "email", true],
  ["Phone number", "phone", false],
  ["LinkedIn profile URL", "text", false],
  ["How many years of professional experience do you have?", "number", false],
  ["referral_source", "text", false],
  ["Cover letter", "textarea", true, { maxLength: 2000 }],
  ["Country", "select", true, { options: ["Romania", "Germany", "United States"] }],
  ["Will you now or in the future require visa sponsorship?", "radio", true, { options: ["Yes", "No"] }],
  ["Which of these have you used?", "checkboxes", false, { options: ["Kafka", "Spark", "Flink"] }],
  ["I have read and accept the privacy notice", "checkbox", true],
  ["Earliest start date", "date", false, { widget: "native" }],
  ["Available from", "date", false, { widget: "text", format: "dd/mm/yyyy" }],
  ["Resume/CV", "file", true, { accept: ".pdf,.doc,.docx" }],
  ["Additional information", "richtext", false],
  ["English level", "dropdown", false, { widget: "listbox" }],
  ["Current location", "location", false],
  ["Do you want to work remotely?", "radio", true, { widget: "aria", options: ["Remote", "Hybrid"] }],
  ["Expected salary", "text", false]
];

try {
  const page = await browser.newPage("/test/fixtures/apply/engine/all-kinds.html");
  await page.injectIsolated(["pagecheck.js", "content-apply-kit.js"]);
  const scan = await page.deliver({ type: "APPLY_SCAN" });

  await test("8.1 the scan answers in the content script's own world", () => {
    assert.equal(scan.ok, true, scan.error);
    assert.equal(scan.hasForm, true);
    assert.equal(scan.hasFile, true);
    assert.equal(scan.situation, null);
    assert.equal(scan.confirmation, null);
    assert.equal(scan.lang, "en");
  });

  await test("8.1 every field: its question, kind and required flag", () => {
    const got = scan.fields.map((f) => [f.question, f.kind, f.required]);
    assert.deepEqual(got, EXPECTED.map(([q, k, r]) => [q, k, r]));
    EXPECTED.forEach(([q, , , extra = {}], i) => {
      for (const [key, value] of Object.entries(extra)) assert.deepEqual(scan.fields[i][key], value, `${q}: ${key}`);
    });
  });

  await test("8.1 the header's search box, the newsletter and the hidden input are not the form's", () => {
    assert.ok(!scan.fields.some((f) => /search|newsletter|job_id/i.test(`${f.question} ${f.name}`)));
  });

  await test("8.1 the step buttons are found by their words, not their place", () => {
    assert.equal(scan.steps.next.text, "Continue");
    assert.equal(scan.steps.submit.text, "Submit application");
    assert.equal(scan.steps.review, null);
  });

  await test("8.1 validation messages: the invalid field's and the page alert", () => {
    const salary = scan.fields.find((f) => f.question === "Expected salary");
    assert.deepEqual(scan.validation, [
      { field: salary.id, text: "Enter a number" },
      { field: null, text: "Please fix the errors below." }
    ]);
  });

  await test("8.1 Romanian step words are found too", async () => {
    await page.goto("/test/fixtures/apply/engine/romanian.html");
    await page.injectIsolated(["pagecheck.js", "content-apply-kit.js"]);
    const r = await page.deliver({ type: "APPLY_SCAN" });
    assert.equal(r.steps.next.text, "Următorul");
    assert.equal(r.steps.submit, null, "Trimite is on the last step only");
    assert.deepEqual(r.fields.map((f) => [f.question, f.kind, f.required]), [
      ["Prenume", "text", true],
      ["Aveți drept de muncă în UE?", "radio", true]
    ]);
    await page.goto("/test/fixtures/apply/engine/romanian.html#last");
    await page.injectIsolated(["pagecheck.js", "content-apply-kit.js"]);
    await page.run(() => {
      document.querySelector("#next").remove();
      const b = document.createElement("button");
      b.textContent = "Trimite candidatura";
      document.querySelector("form").append(b);
    });
    const last = await page.deliver({ type: "APPLY_SCAN" });
    assert.equal(last.steps.submit.text, "Trimite candidatura");
  });

  await test("8.1 a confirmation page is recognised", async () => {
    await page.goto("/test/fixtures/apply/engine/thanks.html");
    await page.injectIsolated(["pagecheck.js", "content-apply-kit.js"]);
    const r = await page.deliver({ type: "APPLY_CHECK" });
    assert.match(r.confirmation, /^Thank you for applying/i);
  });

  await test("8.1 reading clicks nothing", async () => {
    assert.deepEqual(await page.clicks(), []);
    for (const p of page.problems) console.log(`     page: ${p}`);
  });
} finally {
  await browser.close();
}

done();
