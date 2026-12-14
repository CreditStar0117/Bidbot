// Setting values the page keeps (tasks 8.2 and 8.3), in headless Chrome on a
// fixture built with React, React-Select, MUI, Select2 and intl-tel-input: each
// value must end up in the page's own state, not only in the DOM; a widget
// that ignores synthetic events reads back as unfilled; uploads reach the
// page's handler as Files with the right name, type and bytes.
import assert from "node:assert/strict";
import { startBrowser } from "./browser.mjs";
import { ensureWidgets } from "./widgets/build.mjs";
import { pickFile } from "../answers.js";
import { test, done, until } from "./harness.mjs";

await ensureWidgets();
const browser = await startBrowser({ port: 9334 });

const PDF = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n");
const DOCX = Buffer.from("PK\u0003\u0004 a word document stand-in");
const b64 = (buf) => buf.toString("base64");

try {
  const page = await browser.newPage("/test/fixtures/apply/widgets/widgets.html");
  await until(() => page.run(() => !!window.__ready), "the widgets to render", 10000);
  await page.injectIsolated(["pagecheck.js", "content-apply-kit.js"]);
  const scan = await page.deliver({ type: "APPLY_SCAN" });
  const field = (q) => {
    const f = scan.fields.find((x) => x.question === q);
    assert.ok(f, `no field "${q}" in ${scan.fields.map((x) => x.question).join(" | ")}`);
    return f;
  };
  const state = () => page.run(() => JSON.parse(JSON.stringify(window.__state)));

  await test("8.2 each widget is read as the kind it is", () => {
    const kinds = Object.fromEntries(scan.fields.map((f) => [f.question, [f.kind, f.widget]]));
    assert.deepEqual(kinds["Full name"], ["text", null]);
    assert.deepEqual(kinds["Years of experience"], ["dropdown", "react-select"]);
    assert.deepEqual(kinds["Preferred language"], ["dropdown", "mui"]);
    assert.deepEqual(kinds["English level"], ["dropdown", "listbox"]);
    assert.deepEqual(kinds["Notice period"], ["dropdown", "select2"]);
    assert.deepEqual(kinds["Phone"], ["phone", "intl-tel-input"]);
    assert.deepEqual(kinds["Location (city)"], ["location", "combobox"]);
    assert.deepEqual(kinds["Additional information"], ["richtext", null]);
    assert.equal(field("Full name").required, true);
    assert.equal(field("Are you authorised to work in the EU?").required, true);
  });

  await test("8.2 a custom dropdown's options are read by opening it, and it closes again", async () => {
    const read = async (q) => (await page.deliver({ type: "APPLY_OPTIONS", id: field(q).id })).options;
    assert.deepEqual(await read("Years of experience"), ["0-2", "3-5", "6-10", "10+"]);
    assert.deepEqual(await read("Preferred language"), ["English", "Romanian", "German"]);
    assert.deepEqual(await read("English level"), ["B2 — Upper intermediate", "C1 — Advanced", "C2 — Proficient"]);
    assert.deepEqual(await read("Notice period"), ["Immediately", "2 weeks", "1 month", "3 months"]);
    const open = await page.run(() => [...document.querySelectorAll('[role="option"]')].filter((o) => o.getClientRects().length).length);
    assert.equal(open, 0, "no menu left open");
    const s = await state();
    assert.equal(s.years, null, "reading picks nothing");
    assert.equal(s.level, "");
  });

  let results;
  await test("8.2 every value is held in the page's own state", async () => {
    const r = await page.deliver({
      type: "APPLY_FILL",
      fills: [
        { id: field("Full name").id, value: "Ana Pop" },
        { id: field("Why do you want to join us?").id, value: "I build data platforms people rely on." },
        { id: field("Country of residence").id, value: "Romania" },
        { id: field("Years of experience").id, value: "10+" },
        { id: field("Preferred language").id, value: "Romanian" },
        { id: field("English level").id, value: "C1 — Advanced" },
        { id: field("Are you authorised to work in the EU?").id, value: "Yes" },
        { id: field("I agree to the processing of my personal data for this application").id, value: true },
        { id: field("Earliest start date").id, value: "2027-01-15" },
        { id: field("Location (city)").id, value: { city: "Paris", country: "France" } },
        { id: field("Additional information").id, value: "Open to relocation within the EU." },
        { id: field("Notice period").id, value: "1 month" },
        { id: field("Phone").id, value: { code: "+40", number: "711 222 333", full: "+40 711 222 333" } }
      ]
    });
    assert.equal(r.ok, true, r.error);
    results = r.results;
    const notKept = results.filter((x) => !x.kept);
    assert.deepEqual(notKept, [], JSON.stringify(notKept));
    const s = await state();
    assert.equal(s.name, "Ana Pop");
    assert.equal(s.why, "I build data platforms people rely on.");
    assert.equal(s.country, "RO");
    assert.equal(s.years, "10+");
    assert.equal(s.language, "Romanian");
    assert.equal(s.level, "C1");
    assert.equal(s.auth, "Yes");
    assert.equal(s.consent, true);
    assert.equal(s.start, "2027-01-15");
    assert.equal(s.location, "Paris, Île-de-France, France", "the suggestion naming the city and the country");
    assert.equal(s.notes, "Open to relocation within the EU.");
    assert.equal(s.notice, "1m");
    assert.equal(s.phone.dial, "40");
    assert.equal(s.phone.number.replace(/\D/g, ""), "711222333");
  });

  await test("8.2 what each field shows afterwards is what was set", () => {
    const shown = Object.fromEntries(results.map((x) => [scan.fields.find((f) => f.id === x.id).question, x.shown]));
    assert.equal(shown["Years of experience"], "10+");
    assert.equal(shown["Preferred language"], "Romanian");
    assert.equal(shown["English level"], "C1 — Advanced");
    assert.equal(shown["Notice period"], "1 month");
    assert.equal(shown["Country of residence"], "Romania");
  });

  await test("8.2 a widget that ignores synthetic events reads back as unfilled", async () => {
    const r = await page.deliver({ type: "APPLY_FILL", fills: [{ id: field("Referral code").id, value: "ABC123" }] });
    assert.equal(r.results[0].kept, false);
    assert.equal((await state()).referral, "");
  });

  await test("8.2 an option the dropdown does not have is not kept, and nothing is picked", async () => {
    const r = await page.deliver({ type: "APPLY_FILL", fills: [{ id: field("Years of experience").id, value: "20+" }] });
    assert.equal(r.results[0].kept, false);
    assert.match(r.results[0].error, /no option "20\+"/);
    assert.equal((await state()).years, "10+", "the earlier choice stands");
  });

  await test("8.3 the resume reaches the page's handler as a File with its name, type and bytes", async () => {
    assert.equal(pickFile(field("Resume/CV").accept), "pdf");
    const r = await page.deliver({
      type: "APPLY_FILL",
      fills: [{ id: field("Resume/CV").id, value: { name: "Ana_Pop_Resume.pdf", type: "application/pdf", base64: b64(PDF) } }]
    });
    assert.equal(r.results[0].kept, true, JSON.stringify(r.results[0]));
    const s = await state();
    assert.deepEqual(s.resume, { name: "Ana_Pop_Resume.pdf", type: "application/pdf", size: PDF.length, head: "%PDF-" });
  });

  await test("8.3 a Word-only input gets the .docx", async () => {
    const accept = field("CV for the agency (Word only)").accept;
    assert.equal(pickFile(accept), "docx");
    const r = await page.deliver({
      type: "APPLY_FILL",
      fills: [{ id: field("CV for the agency (Word only)").id, value: { name: "Ana_Pop_Resume.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", base64: b64(DOCX) } }]
    });
    assert.equal(r.results[0].kept, true);
    const s = await state();
    assert.equal(s.wordcv.name, "Ana_Pop_Resume.docx");
    assert.equal(s.wordcv.size, DOCX.length);
    assert.equal(s.wordcv.head, "PK\u0003\u0004 ");
  });

  await test("8.3 a drop zone that ignores its input gets the file dropped on it", async () => {
    const r = await page.deliver({
      type: "APPLY_FILL",
      fills: [{ id: field("Portfolio (drop a file)").id, value: { name: "Portfolio.pdf", type: "application/pdf", base64: b64(PDF) } }]
    });
    assert.equal(r.results[0].kept, true);
    assert.equal((await state()).portfolio.name, "Portfolio.pdf");
  });

  await test("8.3 the file chooser: PDF first, Word when PDF is excluded, neither is Needs you", () => {
    assert.equal(pickFile(""), "pdf");
    assert.equal(pickFile("application/pdf"), "pdf");
    assert.equal(pickFile("*/*"), "pdf");
    assert.equal(pickFile(".docx"), "docx");
    assert.equal(pickFile(".jpg,.png"), null);
  });

  await test("8.2 nothing was submitted", async () => {
    const clicks = await page.clicks();
    assert.ok(!clicks.some((c) => /Submit application/.test(c)), clicks.join("\n"));
    for (const p of page.problems) console.log(`     page: ${p}`);
  });
} finally {
  await browser.close();
}

done();
