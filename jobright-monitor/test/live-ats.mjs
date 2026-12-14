// The adapters on live application forms, by hand: node test/live-ats.mjs [url …]
//
// Opens each form in headless Chrome, with the kit and the host's adapter,
// and fills it for a made-up applicant (harness.mjs) — then reports each
// field, whether the page kept it, and the final check. It never submits.
// Nothing is sent: every request but a GET is failed — except a GraphQL
// query, which only reads (Ashby loads its form so) — and an upload to the
// ATS's storage is answered here, as the storage would answer it, without
// the file leaving this machine. Needs the network; not part of the suite.
// Exits 1 when an answered field was not kept or the final check fails.
import { startBrowser } from "./browser.mjs";
import { applicantDetails } from "./harness.mjs";
import * as Answers from "../answers.js";
import * as Applicant from "../applicant.js";
import * as Applying from "../applying.js";

const URLS = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [
      "https://job-boards.greenhouse.io/pingidentity/jobs/8975015002",
      "https://job-boards.greenhouse.io/embed/job_app?for=pingidentity&token=8975015002",
      "https://jobs.lever.co/palantir/ac978161-6f46-4f6b-ad9e-a258e642751c/apply",
      "https://jobs.ashbyhq.com/ashby/d42f68db-6279-49e4-8e85-bf41539e92a8/application",
      "https://apply.workable.com/huggingface/j/81B46579FE/apply/",
      "https://windsorai.teamtailor.com/jobs/8436730-backend-engineer/applications/new",
      "https://miaplatform.recruitee.com/o/software-engineer-4/c/new"
    ];

// Answers a person would have given these forms' own questions once.
const STORED = [
  ["How did you hear about this job?", "LinkedIn"],
  ["Language Skill(s) (Check all that apply)", "English (ENG)"],
  ['Which university are you currently attending or did you last attend? Please select "Other (School Not Listed)" if your school is not listed.', "Other - School Not Listed"],
  ["Non-Disclosure Agreement", "I Agree"],
  ["Privacy Statement", "I Agree"],
  ["Have you ever worked in Identity and Access Management (IAM)?", "No"],
  ["Github profile", "https://github.com/example-applicant"],
  ["Can you confirm that everything in this application is true and your own, including your experience and identity?", "YES"],
  ["Did you start your first written answer below with the exact phrase we asked for in the job description?", "NO"],
  ["Do you have a public track record of open-source contributions, such as merged pull requests to libraries, or projects you've authored or actively maintain?", "NO"],
  ["Are you open to working under a full remote work model?", "Yes"],
  ["Have you worked with Linux and Docker in production environments?", "Both"],
  ["How many years of professional experience do you have writing Python in production?", "5"],
  ["This is a contractor role. are you interested/eligable to work as contractor?", "Yes"],
  ["Do you have professional experience building or managing products involving data integrations, APIs, analytics, ETL, or martech?", "Yes"],
  ["Locations", "Sofia - Bulgaria"],
  ["Are you open to a hybrid work model at our Milan office?", "No"],
  ["Do you have experience working at an agency or for an external client?", "No"]
]
  .map(([q, a]) => `Q: ${q}\nA: ${a}`)
  .join("\n\n");
const profile = { ...Applicant.APPLY_DEFAULTS, ...applicantDetails, apLinkedIn: "https://www.linkedin.com/in/example-applicant", storedAnswers: STORED };
const ctx = {
  details: Applicant.detailsOf(profile),
  preferences: Applicant.preferencesOf(profile),
  answers: Applicant.parseAnswers(STORED).answers,
  facts: null,
  mode: "automatic",
  region: "EU",
  now: new Date(),
  coverText: "Dear team, I would like to apply.",
  generated: {}
};
const pdf = (name) => ({ name, type: "application/pdf", base64: Buffer.from(`%PDF-1.4 ${name}`).toString("base64") });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Uploads answered here send no bytes, so the page gets no upload progress;
// a real network would end at 100%.
const PROGRESS = `(() => {
  const open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__url = String(u); return open.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () {
    if (/amazonaws\\.com/.test(this.__url || "")) {
      const xhr = this;
      xhr.addEventListener("readystatechange", () => {
        if (xhr.readyState === 4) try { xhr.upload.dispatchEvent(new ProgressEvent("progress", { lengthComputable: true, loaded: 1, total: 1 })); } catch (e) {}
      });
    }
    return send.apply(this, arguments);
  };
})();`;

// A GraphQL request made only of queries reads; a mutation would write.
function onlyReads({ method, url, postData }) {
  if (method !== "POST" || !/graphql/i.test(url)) return false;
  try {
    const bodies = [].concat(JSON.parse(postData || ""));
    return bodies.length > 0 && bodies.every((b) => typeof b?.query === "string" && /^\s*query\b/.test(b.query));
  } catch {
    return false;
  }
}

async function livePage(browser, url) {
  const page = await browser.newPage();
  const origin = new URL(url).origin;
  page.held = [];
  page.on("Fetch.requestPaused", (p) => {
    const { method, url: to } = p.request;
    if (onlyReads(p.request)) {
      page.cdp("Fetch.continueRequest", { requestId: p.requestId });
    } else if (method === "POST" && /\.s3[.-][a-z0-9-]*\.?amazonaws\.com\//.test(to)) {
      page.held.push(`answered here: ${method} ${to.slice(0, 80)}`);
      const key = `uploads/live-check-${page.held.length}`;
      const xml = `<?xml version="1.0" encoding="UTF-8"?><PostResponse><Location>${to}${key}</Location><Key>${key}</Key></PostResponse>`;
      page.cdp("Fetch.fulfillRequest", {
        requestId: p.requestId,
        responseCode: 201,
        responseHeaders: [
          { name: "Content-Type", value: "application/xml" },
          { name: "Access-Control-Allow-Origin", value: origin },
          { name: "Access-Control-Allow-Credentials", value: "true" }
        ],
        body: Buffer.from(xml).toString("base64")
      });
    } else if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
      page.held.push(`failed: ${method} ${to.slice(0, 80)}`);
      page.cdp("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" });
    } else {
      page.cdp("Fetch.continueRequest", { requestId: p.requestId });
    }
  });
  await page.cdp("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: PROGRESS });
  await page.goto(url);
  // The page's own scripts have taken the form.
  for (let i = 0; i < 30; i++) {
    const ready = await page
      .run(() => [...document.querySelectorAll("input")].some((el) => Object.keys(el).some((k) => k.startsWith("__react"))) || !!window.jQuery)
      .catch(() => false);
    if (ready) break;
    await sleep(500);
  }
  // …and drawn it to the end: some draw the submit button after the fields.
  for (let i = 0; i < 20; i++) {
    const drawn = await page.run(() => [...document.querySelectorAll("button, input[type=submit]")].some((b) => b.type === "submit" || /^\s*(submit|apply)\b/i.test(b.textContent || b.value || ""))).catch(() => false);
    if (drawn) break;
    await sleep(500);
  }
  await sleep(1500);
  const adapter = Applying.adapterFor(new URL(url).hostname);
  await page.injectIsolated(["pagecheck.js", "content-apply-kit.js", ...(adapter ? [adapter.file] : [])]);
  return page;
}

const browser = await startBrowser({ port: 9335 });
let failed = 0;
try {
  for (const url of URLS) {
    const page = await livePage(browser, url);
    const scan = await page.deliver({ type: "APPLY_SCAN" });
    console.log(`\n${url}\n  adapter: ${scan.adapter}, form: ${scan.hasForm}, situation: ${JSON.stringify(scan.situation)}, submit: ${scan.steps?.submit?.text || "-"}`);
    if (!scan.hasForm || scan.situation) {
      failed++;
      continue;
    }
    const fields = [];
    const fills = [];
    for (const f of scan.fields) {
      if (f.kind === "dropdown" && !f.options?.length) f.options = (await page.deliver({ type: "APPLY_OPTIONS", id: f.id })).options || [];
      let a = Answers.answerField(f, ctx);
      if (a.generate) a = { ...a, value: "A generated answer would go here.", allowed: true, source: "generated" };
      fields.push({ ...f, ...a });
      if (a.allowed && a.value != null) fills.push({ id: f.id, value: f.kind === "file" ? pdf(a.value.file === "cover" ? "Example_Cover_Letter.pdf" : "Example_Resume.pdf") : a.value });
    }
    const filled = await page.deliver({ type: "APPLY_FILL", fills });
    const results = Object.fromEntries((filled.results || []).map((r) => [r.id, r]));
    for (const f of fields) {
      const r = results[f.id];
      f.kept = !!r?.kept;
      const mark = f.value == null ? "  -- " : f.kept ? "  ok " : "  NO ";
      if (f.value != null && !f.kept) failed++;
      console.log(`${mark}${f.kind}${f.widget ? `/${f.widget}` : ""}${f.required ? "*" : ""}  ${f.question.slice(0, 60)}${r?.error ? `  (${r.error})` : ""}${f.why && f.value == null && f.required ? `  (${f.why})` : ""}`);
    }
    const check = await page.deliver({ type: "APPLY_CHECK" });
    const final = Applying.finalCheck({ fields, validation: check.validation || [], situation: check.situation });
    console.log(`  final check: ${final.length ? final.join("; ") : "passes"}`);
    if (final.length) failed++;
    const now = await page.run(() => location.href);
    const submits = (await page.clicks()).filter((c) => /type="submit"|btn-submit/.test(c));
    console.log(`  still on the form: ${now === url || now.split("?")[0] === url.split("?")[0]}; submit pressed: ${submits.length}`);
    console.log(`  requests held: ${page.held.join(" | ") || "none"}`);
    if (submits.length) failed++;
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(failed ? `\n${failed} problem(s)` : "\nall answered fields kept; nothing submitted");
process.exit(failed ? 1 : 0);
