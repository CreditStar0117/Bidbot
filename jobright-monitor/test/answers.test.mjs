// The answer engine (tasks 9.1 and 9.2): the question bank maps the fixture
// forms' labels to intents — English and Romanian, unknown labels to none,
// nothing wrongly to a protected intent — and each question is answered from
// the first source that can, with protected questions only from the
// applicant's details or stored answers.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as A from "../answers.js";
import * as Applicant from "../applicant.js";
import { EXT, test, done } from "./harness.mjs";

// Labels as the fixture forms ask them (all-kinds, widgets, romanian, german).
const LABELS = [
  ["First name", "first_name"],
  ["Last name", "last_name"],
  ["Email address", "email"],
  ["Phone number", "phone"],
  ["Phone", "phone"],
  ["LinkedIn profile URL", "linkedin"],
  ["How many years of professional experience do you have?", "years_experience"],
  ["referral_source", "heard_about"],
  ["Cover letter", "cover_letter"],
  ["Country", "country"],
  ["Country of residence", "country"],
  ["Will you now or in the future require visa sponsorship?", "sponsorship"],
  ["Which of these have you used?", null],
  ["I have read and accept the privacy notice", "consent_processing"],
  ["I agree to the processing of my personal data for this application", "consent_processing"],
  ["Earliest start date", "earliest_start"],
  ["Available from", "earliest_start"],
  ["Resume/CV", "resume"],
  ["CV for the agency (Word only)", "resume"],
  ["Additional information", "additional_info"],
  ["English level", "language_level"],
  ["Current location", "location"],
  ["Location (city)", "location"],
  ["Do you want to work remotely?", "work_mode"],
  ["Expected salary", "salary"],
  ["Full name", "full_name"],
  ["Why do you want to join us?", "why_company"],
  ["Years of experience", "years_experience"],
  ["Preferred language", null],
  ["Are you authorised to work in the EU?", "work_auth"],
  ["Referral code", "referral"],
  ["Portfolio (drop a file)", "portfolio"],
  ["Notice period", "notice_period"],
  ["Prenume", "first_name"],
  ["Nume și prenume", "full_name"],
  ["Aveți drept de muncă în UE?", "work_auth"],
  ["Cum ai aflat de acest job?", "heard_about"],
  ["Data de începere", "earliest_start"],
  ["Pretenții salariale", "salary"],
  ["Scrisoare de intenție", "cover_letter"],
  ["Vorname", null],
  ["Lebenslauf", null],
  ["What is your favourite colour?", null],
  ["How many years have you worked with Apache Kafka?", "years_skill"],
  ["Do you have an active security clearance?", "clearance"],
  ["Gender", "gender"],
  ["Are you at least 18 years of age?", "age"],
  ["Have you ever been convicted of a criminal offence?", "criminal"],
  ["Are you bound by a non-compete agreement?", "non_compete"],
  ["I certify that the information in this application is true and complete", "attestation"],
  ["Keep my CV on file for future opportunities", "consent_talent_pool"],
  ["Send me job alerts and news by email", "consent_marketing"],
  ["Source", "heard_about"],
  ["Do you have a public track record of open-source contributions?", null]
];

// Ordinary questions that must never read as protected.
const NOT_PROTECTED = [
  "What was your major?", "General comments", "Message to the hiring team", "Which agency referred you?",
  "Describe a project you are proud of", "What is your current title?", "Generation of reports experience",
  "Average years of experience on your team", "Visual design portfolio", "Engagement model preference",
  "Preferred language", "Agency", "Message", "Website"
];

await test("9.1 each fixture label maps to its intent; unknown labels to none", () => {
  for (const [label, intent] of LABELS) assert.equal(A.intentOf(label)?.intent ?? null, intent, label);
});

await test("9.1 no ordinary label maps to a protected intent", () => {
  for (const label of NOT_PROTECTED) assert.equal(A.intentOf(label)?.protected ?? false, false, `${label} → ${JSON.stringify(A.intentOf(label))}`);
  const protectedOnes = LABELS.filter(([l]) => A.intentOf(l)?.protected).map(([, i]) => i);
  assert.deepEqual([...new Set(protectedOnes)].sort(), ["age", "clearance", "criminal", "gender", "non_compete", "sponsorship", "work_auth"]);
});

await test("9.1 labels are normalised: case, accents, punctuation and filler words", () => {
  assert.equal(A.intentOf("PLEASE ENTER YOUR E-MAIL ADDRESS *")?.intent, "email");
  assert.equal(A.intentOf("Adresa de e-mail")?.intent, "email");
  assert.equal(A.intentOf("Aveti drept de munca in UE")?.region, "EU");
  assert.equal(A.intentOf("Are you legally authorized to work in the United States?").region, "US");
  assert.equal(A.intentOf("Do you have the right to work in Germany?").region, "Germany");
  assert.equal(A.intentOf("How many years have you worked with Apache Kafka?").skill, "kafka");
  assert.equal(A.intentOf("Years of experience in software engineering").intent, "years_experience");
});

// ---- the sources ---------------------------------------------------------------

const master = fs.readFileSync(path.join(EXT, "presets/eu-master-resume.txt"), "utf8");
const now = new Date(2026, 11, 14);
const facts = A.resumeFacts(master, now);
const profile = {
  apFirstName: "Ana", apLastName: "Pop", apEmail: "ana@example.com", apPhoneCode: "+40", apPhone: "711 222 333",
  apCity: "Bucharest", apCountry: "Romania", apWorkAuth: "EU: yes\nUS: no", apSponsorship: "EU: no\nUS: yes",
  apNoticePeriod: "1 month", apEarliestStart: "2 weeks after an offer", apLanguages: "English: C1\nRomanian: Native",
  apSalary: "85000", apSalaryCurrency: "EUR",
  storedAnswers: "Q: How did you hear about us?\nA: Job board\n\nQ: Are you bound by a non-compete agreement?\nA: No"
};
const ctx = (extra = {}) => ({
  details: Applicant.detailsOf(profile),
  preferences: Applicant.preferencesOf(profile),
  answers: Applicant.parseAnswers(profile.storedAnswers).answers,
  facts,
  mode: "automatic",
  region: "EU",
  now,
  coverText: "Dear team,\n\nI build data platforms.",
  ...extra
});
const ask = (field, extra) => A.answerField({ required: true, kind: "text", ...field }, ctx(extra));

await test("9.2 years with Kafka from the EU master resume equals the hand count", () => {
  // eSolutions.tech Mar 2020 – Dec 2026: 82 months; Deloitte May 2019 – Feb 2020: 10.
  assert.equal(facts.skillMonths("Apache Kafka"), 82 + 10);
  const r = ask({ question: "How many years have you worked with Apache Kafka?", kind: "number" });
  assert.deepEqual([r.value, r.source], ["7", "derived"]);
  // Overlaps count once: ALTEN ends May 2019, the month Deloitte starts.
  assert.equal(facts.totalMonths, 155);
  assert.equal(facts.currentTitle, "Senior Software Engineer");
  assert.equal(facts.highest.school, "University POLITEHNICA of Bucharest");
});

await test('9.2 12 years picks "10+"', () => {
  assert.equal(facts.totalYears, 12);
  const r = ask({ question: "Years of experience", kind: "dropdown", options: ["0-2", "3-5", "6-10", "10+"] });
  assert.deepEqual([r.value, r.source, r.confidence, r.allowed], ["10+", "option", "synonym", true]);
  assert.equal(A.matchOption(12, ["Less than 1 year", "1-5 years", "More than 10 years"]).option, "More than 10 years");
  assert.equal(A.matchOption(4, ["0-2 ani", "3-5 ani", "peste 5 ani"]).option, "3-5 ani");
});

await test("9.2 a notice period picks the option of the same length, never a shorter or longer one", () => {
  const options = ["Available immediately", "1 week", "2 weeks", "3 weeks", "1 month", "2 months", "3 months or more"];
  const pick = (a) => A.matchOption(a, options, { intent: "notice_period" })?.option ?? null;
  assert.equal(pick("30 days"), "1 month");
  assert.equal(pick("4 weeks"), "1 month");
  assert.equal(pick("Immediately"), "Available immediately");
  assert.equal(pick("120 days"), "3 months or more");
  assert.equal(pick("45 days"), null, "not rounded either way");
  // The profile's value fits no option: the person's own answer to the question does.
  const details = { ...ctx().details, noticePeriod: "45 days" };
  const field = { question: "Notice period / availability", kind: "dropdown", options };
  assert.equal(ask(field, { details }).value, null);
  const stored = ask(field, { details, answers: Applicant.parseAnswers("Q: Notice period / availability\nA: 2 months").answers });
  assert.deepEqual([stored.value, stored.source, stored.allowed], ["2 months", "stored", true]);
});

await test('9.2 "yes" picks "Da"', () => {
  assert.deepEqual(A.matchOption("yes", ["Da", "Nu"]), { option: "Da", confidence: "synonym" });
  const r = ask({ question: "Aveți drept de muncă în UE?", kind: "radio", options: ["Da", "Nu"] });
  assert.deepEqual([r.value, r.source, r.allowed], ["Da", "option", true]);
  const us = ask({ question: "Will you require sponsorship to work in the US?", kind: "radio", options: ["Yes", "No"] });
  assert.equal(us.value, "Yes", "the US answer from this profile's own value");
  const eu = ask({ question: "Do you need visa sponsorship to work in Germany?", kind: "radio", options: ["Yes", "No"] });
  assert.equal(eu.value, "No", "Germany is answered from the EU line");
});

await test("9.2 a fuzzy option match is a guess, not allowed in automatic", () => {
  const field = { question: "How did you hear about this job?", kind: "select", options: ["Job boards (e.g. eJobs)", "Company website", "Employee referral"] };
  const auto = ask(field);
  assert.deepEqual([auto.value, auto.confidence, auto.allowed], ["Job boards (e.g. eJobs)", "guess", false]);
  assert.match(auto.why, /only a guess/);
  const supervised = ask(field, { mode: "supervised" });
  assert.equal(supervised.allowed, true);
});

await test("9.2 a protected question with no stored answer returns none", () => {
  const r = ask({ question: "Do you have an active security clearance?", kind: "radio", options: ["Yes", "No"] });
  assert.deepEqual([r.value, r.allowed], [null, false]);
  assert.match(r.why, /answered only from your details or stored answers/);
  const stored = ask({ question: "Are you bound by a non-compete agreement?", kind: "radio", options: ["Yes", "No"] });
  assert.deepEqual([stored.value, stored.source], ["No", "stored"], "an exact option keeps its source");
  const unknownCountry = ask({ question: "Are you authorized to work in Canada?", kind: "radio", options: ["Yes", "No"] });
  assert.equal(unknownCountry.value, null, "a country not in the details is not guessed");
});

await test("9.2 details first, stored second; diversity declines; consents follow the preferences", () => {
  assert.equal(ask({ question: "First name" }).value, "Ana");
  assert.deepEqual(ask({ question: "Phone", kind: "phone" }).value, { code: "+40", number: "711 222 333", full: "+40 711 222 333", country: "Romania" });
  assert.deepEqual(ask({ question: "Current location", kind: "location" }).value, { city: "Bucharest", country: "Romania", text: "Bucharest, Romania" });
  assert.deepEqual([ask({ question: "Cum ai aflat de acest job?" }).value, ask({ question: "Cum ai aflat de acest job?" }).source], ["Job board", "stored"]);
  assert.equal(ask({ question: "Gender", kind: "select", options: ["Female", "Male", "I don't wish to answer"] }).value, "I don't wish to answer");
  assert.equal(ask({ question: "English level", kind: "select", options: ["Beginner", "Intermediate", "Advanced", "Native"] }).value, "Advanced");
  assert.equal(ask({ question: "Country", kind: "select", options: ["Germania", "România", "Ungaria"] }).value, "România");
  assert.equal(ask({ question: "I agree to the processing of my personal data", kind: "checkbox" }).value, true);
  assert.equal(ask({ question: "Send me job alerts and news by email", kind: "checkbox", required: false }).value, false);
  const attest = ask({ question: "I certify that the information in this application is true and complete", kind: "checkbox" });
  assert.equal(attest.allowed, false, "off by default: Needs you");
  assert.equal(A.answerField({ question: "I certify that the information in this application is true and complete", kind: "checkbox", required: true }, ctx({ preferences: { ...Applicant.preferencesOf(profile), attestation: true } })).value, true);
});

await test("9.2 dates, files and the cover letter", () => {
  assert.equal(ask({ question: "Earliest start date", kind: "date" }).value, "2026-12-28");
  assert.deepEqual(ask({ question: "Resume/CV", kind: "file", accept: ".pdf,.docx" }).value, { file: "resume", format: "pdf" });
  assert.deepEqual(ask({ question: "CV (Word only)", kind: "file", accept: ".docx" }).value, { file: "resume", format: "docx" });
  assert.match(ask({ question: "Resume", kind: "file", accept: ".jpg" }).why, /takes neither PDF nor Word/);
  assert.deepEqual(ask({ question: "Cover letter", kind: "file", accept: "" }).value, { file: "cover", format: "pdf" });
  assert.equal(ask({ question: "Cover letter", kind: "textarea" }).value, "Dear team,\n\nI build data platforms.");
  assert.equal(A.fitText("One. Two three four. Five six seven eight nine.", 22), "One. Two three four.");
});

await test("9.2 a video answer is the person's, recorded in the tab", () => {
  for (const field of [
    { question: "Tell us about yourself in a short video", kind: "file", widget: "video", required: true },
    { question: "Your CV as a video", kind: "file", accept: "video/*,video/mp4;capture=camcorder" },
    { question: "Upload a file", kind: "file", accept: ".mp4,.mov,.webm" }
  ]) {
    const a = ask(field);
    assert.equal(a.value, null, field.question);
    assert.match(a.why, /asks for a video: record it in the tab, then press Continue/);
  }
  assert.deepEqual(ask({ question: "Resume", kind: "file", accept: ".pdf,.mp4" }).value, { file: "resume", format: "pdf" }, "a list that takes a PDF too is not a video");
});

await test("9.2 a number box takes the number alone", () => {
  assert.equal(ask({ question: "What are your salary expectations?", kind: "number" }).value, "85000", "the profile's 85000 EUR");
  assert.equal(ask({ question: "What are your salary expectations?", kind: "text" }).value, "85000 EUR", "a text box takes it whole");
  for (const [text, n] of [["91,000 EUR", "91000"], ["€ 4.500", "4500"], ["60k", "60000"], ["62.5K EUR", "62500"], ["2.5 years", "2.5"], ["30 days", "30"], ["none", null]]) {
    assert.equal(A.numberIn(text), n, text);
  }
});

await test("9.2 open questions are generated, or Needs you when generated answers are off", () => {
  const field = { question: "Why do you want to join us?", kind: "textarea", maxLength: 500 };
  assert.equal(ask(field).generate, true);
  const off = ask(field, { preferences: { ...Applicant.preferencesOf(profile), generatedAnswers: false } });
  assert.equal(off.allowed, false);
  assert.match(off.why, /generated answers are off/);
  const cached = ask(field, { generated: { [Applicant.normalizeQuestion(field.question)]: "Because of the data platform." } });
  assert.deepEqual([cached.value, cached.source], ["Because of the data platform.", "generated"]);
  // An optional field is filled only from sources 1–3.
  const optional = A.answerField({ question: "Additional information", kind: "textarea", required: false }, ctx());
  assert.deepEqual([optional.value, optional.generate, optional.why], [null, undefined, null]);
});

await test("9.1 a German form is a language stop; an English or Romanian one is not", () => {
  const german = { lang: "de", fields: [{ question: "Vorname" }, { question: "Nachname" }, { question: "Lebenslauf" }] };
  assert.deepEqual(A.languageStop(german), { kind: "language", reason: 'the form is in "de", which BidBot does not read' });
  assert.equal(A.languageStop({ lang: "ro", fields: [{ question: "Prenume" }] }), null);
  assert.equal(A.languageStop({ lang: "de", fields: [{ question: "Email" }] }), null, "a German page asking for an email is still read");
});

done();
