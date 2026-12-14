// The quality gate (tasks 5.1–5.3): rules on profiles and the EU templates'
// rules; each rule failing its own canned answer and a clean one passing; in
// a plan run, a failing answer written once more and, failing again, saved
// held with its reasons; a run started from the panel only warning.
import assert from "node:assert/strict";
import {
  test, done, until, createChrome, createNetwork, loadWorker, quiet,
  fakeBoards, fakePostings, card, profile
} from "./harness.mjs";
import { parseRules, checkAnswer, EU_QUALITY, correctionsText } from "../quality.js";

// ---- a canned answer in the EU prompts' shape ---------------------------------

const ROLES = [
  ["eSolutions.tech", "Senior Software Engineer", "Bucharest, Romania", "Mar 2020 - Present"],
  ["Deloitte", "Big Data Engineer", "Bucharest, Romania", "May 2019 - Feb 2020"],
  ["ALTEN Romania", "Software Engineer", "Bucharest, Romania", "Mar 2018 - May 2019"],
  ["Bigstep", "Software Engineer", "Bucharest, Romania", "May 2014 - Feb 2018"],
  ["Info World", "Junior Software Developer", "Bucharest, Romania", "Jul 2013 - Sep 2013"]
];
// 29 words, two of them in <strong>.
const bullet = (i) =>
  `Engineered a <strong>Kafka</strong> pipeline number ${i} that moved telemetry from devices into <strong>PostgreSQL</strong> stores, cutting the time to insight for operators by twelve percent across all regions served daily.`;
const SKILLS = [
  "Languages & Frameworks: Kotlin, Java, Python, TypeScript, Spring Boot",
  "Cloud & Infrastructure: Google Cloud, Kubernetes, Docker, Terraform, Helm",
  "Frontend and UI/UX: React, Redux, HTML5, CSS3, Storybook",
  "Backend & APIs: REST, gRPC, GraphQL, Flask, Kafka Streams",
  "Databases & Storage: PostgreSQL, TimescaleDB, Elasticsearch, Redis, MongoDB",
  "DevOps & Testing: Jenkins, JUnit, Pytest, Grafana, Prometheus"
];
const SUMMARY = "As far as I remember I've always chosen activities which leads me to acquire knowledge.";

function euParsed({ bullets = [7, 5, 5, 5, 2], skills = SKILLS, headline = "Senior Software Engineer", roles = ROLES, edit = null } = {}) {
  const parsed = {
    CONTACT: ["Ana Pop", headline, "Bucharest, Romania", "ana@example.com", "+40 700 000 000", "https://linkedin.com/in/ana"],
    SUMMARY,
    SKILLS: [...skills],
    EXPERIENCE: roles.map((r, i) => [...r, ...Array.from({ length: bullets[i] ?? 0 }, (_, j) => bullet(`${i}.${j}`))]),
    CERTIFICATIONS: ["Machine Learning, Coursera (Nov 2020)"],
    EDUCATION: [["University POLITEHNICA of Bucharest", [["Bachelor's degree", "Computer Science"]], "2015"]],
    coverletter: "Dear Hiring Manager,\n\nI would like to apply.\n\nBest regards,\nAna Pop"
  };
  edit?.(parsed);
  return parsed;
}

const source = (parsed) => {
  const { coverletter, ...resume } = parsed;
  return `const resume = ${JSON.stringify(resume, null, 2)};\nconst coverletter = ${JSON.stringify(coverletter)};`;
};

const EU_FULLSTACK_RULES = { ...EU_QUALITY, qualityHeadline: "Senior Software Engineer" };
const { rules } = parseRules(EU_FULLSTACK_RULES);
const check = (parsed, opts = {}) => checkAnswer(parsed, rules, { fixedSummary: SUMMARY, coverletter: parsed.coverletter, ...opts });

// ---- 5.2 the gate on canned answers ---------------------------------------------

await test("5.2 a clean answer passes every rule", () => {
  assert.deepEqual(check(euParsed()), []);
});

await test("5.2 dashes and spacing in dates do not count", () => {
  const parsed = euParsed({ edit: (p) => (p.EXPERIENCE[0][3] = "Mar 2020 – Present") });
  assert.deepEqual(check(parsed), []);
});

await test("5.2 a role missing fails the role count", () => {
  const f = check(euParsed({ roles: ROLES.slice(0, 4) }));
  assert.ok(f.includes("4 roles, expected 5"), f.join(" | "));
});

await test("5.2 a changed title, company, location or dates each fail", () => {
  const f = check(
    euParsed({
      edit: (p) => {
        p.EXPERIENCE[1][1] = "Lead Data Engineer";
        p.EXPERIENCE[2][0] = "ALTEN";
        p.EXPERIENCE[3][2] = "Cluj, Romania";
        p.EXPERIENCE[4][3] = "2013";
      }
    })
  );
  assert.ok(f.includes('Deloitte: title "Lead Data Engineer", expected "Big Data Engineer"'), f.join(" | "));
  assert.ok(f.includes('role 3: company "ALTEN", expected "ALTEN Romania"'), f.join(" | "));
  assert.ok(f.includes('Bigstep: location "Cluj, Romania", expected "Bucharest, Romania"'), f.join(" | "));
  assert.ok(f.includes('Info World: dates "2013", expected "Jul 2013 - Sep 2013"'), f.join(" | "));
  assert.equal(f.length, 4);
});

await test("5.2 a wrong bullet count fails as 'Deloitte: 4 bullets, expected 5'", () => {
  assert.deepEqual(check(euParsed({ bullets: [7, 4, 5, 5, 2] })), ["Deloitte: 4 bullets, expected 5"]);
});

await test("5.2 a wrong number of skill lines fails", () => {
  assert.deepEqual(check(euParsed({ skills: SKILLS.slice(0, 5) })), ["5 skill lines, expected 6"]);
});

await test("5.2 a short bullet fails, counting words not tags", () => {
  const f = check(euParsed({ edit: (p) => (p.EXPERIENCE[0][5] = "Built <strong>React</strong> screens for the client portal.") }));
  assert.deepEqual(f, ["eSolutions.tech bullet 2: 7 words, at least 25"]);
});

await test("5.2 a banned verb fails in any case, but not inside another word", () => {
  const f = check(
    euParsed({
      edit: (p) => {
        p.EXPERIENCE[1][4] = `Led ${p.EXPERIENCE[1][4]}`;
        p.EXPERIENCE[0][4] = p.EXPERIENCE[0][4].replace("pipeline", "pipeline architecture"); // a noun, allowed
        p.EXPERIENCE[0][6] = p.EXPERIENCE[0][6].replace("pipeline", "pipeline, collaborating with QA,");
        p.EXPERIENCE[2][4] = p.EXPERIENCE[2][4].replace("moved", "modeled"); // "led" inside a word
      }
    })
  );
  assert.deepEqual(f, ['eSolutions.tech bullet 3 uses "Collaborating"', 'Deloitte bullet 1 uses "Led"']);
});

await test("5.2 a different headline fails", () => {
  assert.deepEqual(check(euParsed({ headline: "Full Stack Engineer" })), [
    'headline "Full Stack Engineer", expected "Senior Software Engineer"'
  ]);
});

await test("5.2 placeholders fail wherever they are, the cover letter included", () => {
  const f = check(
    euParsed({
      edit: (p) => {
        p.EXPERIENCE[0][4] = p.EXPERIENCE[0][4].replace("twelve percent", "[X%]");
        p.coverletter = "Dear {{HIRING_MANAGER}}, I would like to join [Company].";
      }
    })
  );
  assert.deepEqual(f.sort(), ["placeholder [Company] left in the answer", "placeholder [X%] left in the answer", "placeholder {{HIRING_MANAGER}} left in the answer"]);
});

await test("5.2 the fixed summary must be the summary and be in the document", () => {
  assert.deepEqual(check(euParsed({ edit: (p) => (p.SUMMARY = "Something else.") })), ["the fixed summary is missing from the resume"]);
  assert.deepEqual(check(euParsed(), { summaryPlaced: false }), ["the fixed summary is missing from the resume"]);
  assert.deepEqual(checkAnswer(euParsed({ edit: (p) => (p.SUMMARY = "Mine.") }), rules, {}), [], "no fixed summary, no rule");
});

await test("5.2 no rules: only placeholders are checked", () => {
  const none = parseRules({}).rules;
  assert.deepEqual(checkAnswer(euParsed({ bullets: [1, 1, 1, 1, 1], skills: ["x"] }), none, {}), []);
});

await test("5.1 rules that cannot be read say why", () => {
  const { errors } = parseRules({ qualityRoles: "Engineer | Acme", qualityBullets: "7/x", qualitySkillLines: "six", qualityMinWords: "0" });
  assert.deepEqual(errors, [
    "roles, line 1: write it as Title | Company | Location | Dates",
    "bullets per role must be numbers separated by /, such as 7/5/5/5/2",
    "skill lines must be a whole number from 1 to 30",
    "words per bullet must be a whole number from 1 to 200"
  ]);
  assert.deepEqual(parseRules({ ...EU_QUALITY, qualityBullets: "7/5/5/5" }).errors, ["bullets per role lists 4 numbers for 5 roles"]);
});

await test("5.3 the corrections come as a short list under their own heading", () => {
  assert.equal(
    correctionsText(["Deloitte: 4 bullets, expected 5"]),
    "=== CORRECTIONS ===\nYour previous answer for this job broke these rules of the prompt. Write the whole answer again, fixing each of them:\n- Deloitte: 4 bullets, expected 5"
  );
});

// ---- the worker ---------------------------------------------------------------------

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();

const euProfile = profile("EU", { ...EU_FULLSTACK_RULES, resumeStyle: "EU-1" });
state.local.profile = { ...euProfile, apiKey: "sk-test" };
state.local.savedProfiles = { "EU full stack": euProfile };
const worker = await loadWorker(state);

await test("5.1 loading “EU · Full stack” fills the rules", async () => {
  const r = await worker.call({ type: "LOAD_PROFILE", name: "EU · Full stack", template: true });
  assert.equal(r.ok, true, r.error);
  const { rules: loaded, errors } = parseRules(r.fields);
  assert.deepEqual(errors, []);
  assert.equal(loaded.roles.length, 5);
  assert.deepEqual(loaded.roles[1], { title: "Big Data Engineer", company: "Deloitte", location: "Bucharest, Romania", dates: "May 2019 - Feb 2020" });
  assert.deepEqual(loaded.bullets, [7, 5, 5, 5, 2]);
  assert.equal(loaded.skillLines, 6);
  assert.equal(loaded.minWords, 25);
  for (const w of ["Led", "Architected", "Collaborated"]) assert.ok(loaded.banned.includes(w), w);
  assert.equal(loaded.headline, "Senior Software Engineer");
  const data = await worker.call({ type: "LOAD_PROFILE", name: "EU · Data engineer", template: true });
  assert.equal(data.fields.qualityHeadline, "Senior Data Engineer");
});

await test("5.1 the template's roles match its prompt's fixed list", async () => {
  const r = await worker.call({ type: "LOAD_PROFILE", name: "EU · Full stack", template: true });
  for (const line of r.fields.qualityRoles.split("\n")) {
    const [title, company, location, dates] = line.split(" | ");
    assert.ok(r.fields.prompt.includes(`${title} | ${company} | ${location} | ${dates}`), line);
  }
});

await test("5.1 Save refuses rules it cannot read, and keeps good ones", async () => {
  const bad = await worker.call({ type: "SET_PROFILE", patch: { qualityBullets: "7/x" } });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /^quality rules: bullets per role must be numbers separated by \//);
  const good = await worker.call({ type: "SAVE_PROFILE_AS", name: "Rules", profile: { ...euProfile, qualityBullets: "7/5/5/5/3" } });
  assert.equal(good.ok, true, good.error);
  assert.equal(state.local.savedProfiles.Rules.qualityBullets, "7/5/5/5/3");
  await worker.call({ type: "DELETE_PROFILE", name: "Rules" });
  await worker.call({ type: "SET_PROFILE", patch: { ...euProfile } });
});

// Answers in order: answers[n - 1] for the nth OpenAI call of a test.
let answers = [];
let calls = 0;
net.openai = (body) => {
  const parsed = answers[Math.min(calls++, answers.length - 1)];
  return { status: 200, json: { model: body.model, choices: [{ message: { content: source(parsed) } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } };
};

let n = 0;
let boardCards = [];
fakeBoards(state, () => worker, { cards: () => boardCards });
fakePostings(state);

const { plan: saved } = await worker.call({
  type: "SAVE_PLAN",
  plan: { name: "Gate", enabled: false, steps: [{ source: "ejobs", titles: ["software engineer"], profile: "EU full stack" }] }
});

async function planWith(list) {
  answers = list;
  calls = 0;
  boardCards = [card("ejobs", ++n, `Engineer ${n}`)];
  net.requests.length = 0;
  const before = (await worker.call({ type: "GET_HISTORY" })).history.length;
  assert.equal((await worker.call({ type: "RUN_PLAN", id: saved.id })).ok, true);
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === before + 1, "the plan to end", 10000);
  const entry = (await worker.call({ type: "GET_HISTORY" })).history[0];
  const openai = net.requests.filter((r) => r.url.startsWith("https://api.openai.com/"));
  const saves = net.requests.filter((r) => r.url.endsWith("/save-data"));
  return { pair: entry.pairs[0], openai, saves };
}

await test("5.3 a clean answer is saved without a hold, written once", async () => {
  const { pair, openai, saves } = await planWith([euParsed()]);
  const { jobs } = await chrome.storage.local.get("jobs");
  assert.deepEqual(jobs.find((j) => j.title === `Engineer ${n}`).detail.resume.gate, []);
  assert.equal(openai.length, 1);
  assert.equal(saves.length, 1);
  assert.equal(saves[0].body.hold, undefined, "an ordinary save is the same request as before");
  assert.equal(pair.saved, 1);
  assert.equal(pair.regenerated, 0);
});

await test("5.3 fail then pass: written again with the failures after the inputs, saved unheld, one regeneration", async () => {
  const led = euParsed({ edit: (p) => (p.EXPERIENCE[0][4] = `Led ${p.EXPERIENCE[0][4]}`) });
  const { pair, openai, saves } = await planWith([led, euParsed()]);
  assert.equal(openai.length, 2);
  const [first, second] = openai.map((r) => r.body.messages);
  assert.equal(second[0].content, first[0].content, "the prompt goes out unchanged");
  assert.equal(second[0].content, euProfile.prompt);
  const user = second[1].content;
  assert.ok(user.startsWith(first[1].content), "the inputs come first, as before");
  assert.ok(user.indexOf("=== MASTER RESUME ===") < user.indexOf("=== CORRECTIONS ==="));
  assert.ok(user.endsWith('- eSolutions.tech bullet 1 uses "Led"'), user.slice(-200));
  assert.equal(saves.length, 1);
  assert.equal(saves[0].body.hold, undefined);
  assert.equal(pair.regenerated, 1);
  assert.equal(pair.saved, 1);
  assert.equal(pair.held, 0);
  assert.equal(pair.generated, 1, "one job, one resume");
});

await test("5.3 fail twice: saved with hold and the reasons; the history counts it held", async () => {
  const four = euParsed({ bullets: [7, 4, 5, 5, 2] });
  const { pair, openai, saves } = await planWith([four, four]);
  assert.equal(openai.length, 2, "written once more, not again after that");
  assert.equal(saves.length, 1);
  assert.equal(saves[0].body.hold, true);
  assert.deepEqual(saves[0].body.holdReasons, ["Deloitte: 4 bullets, expected 5"]);
  assert.equal(pair.held, 1);
  assert.equal(pair.saved, 0);
  assert.equal(pair.regenerated, 1);
  assert.deepEqual(pair.reasons.find((r) => r.kind === "held").reason, "Deloitte: 4 bullets, expected 5");
  const { jobs } = await chrome.storage.local.get("jobs");
  const job = jobs.find((j) => j.title === `Engineer ${n}`);
  assert.deepEqual(job.detail.resume.hold, ["Deloitte: 4 bullets, expected 5"]);
});

await test("5.3 a run started with Start warns and saves, with no regeneration and no hold", async () => {
  answers = [euParsed({ skills: SKILLS.slice(0, 5) })];
  calls = 0;
  boardCards = [card("ejobs", ++n, `Engineer ${n}`)];
  net.requests.length = 0;
  const r = await worker.call({ type: "START", options: { source: "ejobs", searchTitle: "software engineer" } });
  assert.equal(r.ok, true, r.error);
  const job = await until(async () => {
    const { jobs = [] } = await chrome.storage.local.get("jobs");
    return jobs.find((j) => j.title === `Engineer ${n}` && j.detail?.save);
  }, "the job to be saved");
  await worker.call({ type: "STOP" });
  assert.equal(net.requests.filter((x) => x.url.startsWith("https://api.openai.com/")).length, 1);
  assert.equal(job.detail.save.ok, true);
  assert.deepEqual(job.detail.resume.gate, ["5 skill lines, expected 6"]);
  assert.equal(job.detail.resume.hold, undefined);
  const save = net.requests.find((x) => x.url.endsWith("/save-data"));
  assert.equal(save.body.hold, undefined);
});

done();
