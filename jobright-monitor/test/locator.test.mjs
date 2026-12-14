// The locator in the real worker (task 8.4): from the posting to the form —
// a link followed, a board's Apply pressed and the tab it opens adopted, an
// ATS's own posting followed on to its form, a form embedded in a frame,
// apply by email, no form found, LinkedIn never followed, and a site BidBot
// may not read.
import assert from "node:assert/strict";
import {
  test, done, until, createChrome, createNetwork, loadWorker, quiet,
  profile, applyPage, applyBackend, basicFields, applicantDetails
} from "./harness.mjs";

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
state.local.profile = { ...profile("EU", applicantDetails), apiKey: "sk-test" };

const pages = new Map(); // url -> (message, tab, frameId) => reply
state.pageFor = (url) => pages.get(url) || null;
const db = applyBackend(net);
const worker = await loadWorker(state);

const applying = () => state.local.applying || { jobs: [] };
const jobFor = (n) => applying().jobs.find((j) => j.recordId === n);
const settled = (n) =>
  until(() => ["needs-you", "waiting-approval", "confirmed"].includes(jobFor(n)?.state) && jobFor(n), `job ${n} to settle`, 30000);

// A posting on a board: no kit, but applylink.js answers FIND_APPLY and
// PRESS_APPLY.
function posting(href, { find, press } = {}) {
  const seen = [];
  pages.set(href, async (m, tab) => {
    seen.push(m.type);
    if (m.type === "FIND_APPLY") return { ok: true, ...find };
    if (m.type === "PRESS_APPLY") return { ok: true, pressed: true, ...(await press?.(tab)) };
    return undefined;
  });
  return seen;
}

async function apply(n, href, apply) {
  db.records[n] = { id: n, status: "saved", apply_status: "none" };
  state.local.jobs = [
    ...(state.local.jobs || []),
    {
      key: href,
      href,
      title: `Engineer ${n}`,
      company: `Firm ${n}`,
      detail: { ok: true, descriptionText: "Python.", resume: { ok: true, html: "<p>x</p>", coverletter: "Dear team, I would like to apply." }, save: { ok: true, id: n }, apply }
    }
  ];
  const r = await worker.call({ type: "APPLY_JOB", key: href });
  assert.equal(r.ok, true, r.error);
}

const hadUrl = (re) => [...state.tabs.values()].some((t) => re.test(t.url)) || state.executeScript.some((x) => re.test(JSON.stringify(x)));

await test("8.4 a link out is followed to the ATS form", async () => {
  const form = applyPage({ url: "https://jobs.lever.example/acme/1/apply", steps: [basicFields()] });
  pages.set(form.url, form.answer);
  posting("https://remjobs.example/posting/1", { find: { kind: "link", url: form.url } });
  await apply(1, "https://remjobs.example/posting/1", { kind: "link", host: "jobs.lever.example", url: form.url });
  const job = await settled(1);
  assert.equal(job.state, "waiting-approval");
  assert.equal(job.host, "jobs.lever.example");
  assert.ok(form.fills.length >= 4, "filled on the ATS");
});

await test("8.4 a board's Apply that opens a new tab: that tab is adopted and its form filled", async () => {
  const form = applyPage({ url: "https://boards.greenhouse.example/acme/jobs/2", steps: [basicFields()] });
  pages.set(form.url, form.answer);
  let postingTab = null;
  posting("https://hipo.example/posting/2", {
    find: { kind: "board" },
    press: async (tab) => {
      postingTab = tab.id;
      await chrome.tabs.create({ url: form.url, openerTabId: tab.id, windowId: tab.windowId, active: true });
      return {};
    }
  });
  await apply(2, "https://hipo.example/posting/2", { kind: "board", host: "hipo.example", url: "https://hipo.example/posting/2" });
  const job = await settled(2);
  assert.equal(job.state, "waiting-approval");
  assert.notEqual(job.tabId, postingTab, "working in the new tab");
  assert.equal(state.tabs.get(job.tabId).url, form.url);
  assert.equal(state.tabs.has(postingTab), false, "the posting's tab was closed");
  assert.ok(form.fills.length >= 4);
});

// An ATS's own posting page: the kit is there (no form yet), and so is
// applylink.js, which answers FIND_APPLY and PRESS_APPLY.
function atsPosting(url, { find, press, then = null }) {
  const seen = [];
  let opened = false;
  pages.set(url, async (m, tab, frameId) => {
    seen.push(m.type);
    if (opened && then) return then(m, tab, frameId);
    if (m.type === "APPLY_PING") return { ok: true, kit: true };
    if (m.type === "APPLY_SCAN") return { ok: true, url, fields: [], hasForm: false, steps: {}, validation: [], situation: null };
    if (m.type === "FIND_APPLY") return { ok: true, ...find };
    if (m.type === "PRESS_APPLY") {
      opened = true;
      return { ok: true, pressed: true, ...(await press?.(tab)) };
    }
    return undefined;
  });
  return seen;
}

await test("8.4 a board's link to an ATS's own posting: that posting's Apply link is followed to the form", async () => {
  const form = applyPage({ url: "https://jobs.lever.example/acme/12/apply", steps: [basicFields()] });
  pages.set(form.url, form.answer);
  const seen = atsPosting("https://jobs.lever.example/acme/12", { find: { kind: "link", url: form.url, label: "Apply for this job" } });
  posting("https://remjobs.example/posting/12", { find: { kind: "link", url: "https://jobs.lever.example/acme/12" } });
  await apply(12, "https://remjobs.example/posting/12", { kind: "link", host: "jobs.lever.example", url: "https://jobs.lever.example/acme/12" });
  const job = await settled(12);
  assert.equal(job.state, "waiting-approval", JSON.stringify(job.need));
  assert.equal(state.tabs.get(job.tabId).url, form.url, "board → the ATS's posting → its form");
  assert.ok(seen.includes("FIND_APPLY"), "the ATS's posting was asked for its Apply");
  assert.ok(form.fills.length >= 4);
});

await test("8.4 an ATS's posting whose Apply opens the form on the same page (an overlay) is pressed, and the form filled there", async () => {
  const url = "https://acme.teamtailor.example/jobs/13-engineer";
  const form = applyPage({ url, steps: [basicFields()] });
  const seen = atsPosting(url, { find: { kind: "board", url, label: "Apply for this job" }, then: form.answer });
  await apply(13, url, { kind: "unknown", host: "acme.teamtailor.example" });
  const job = await settled(13);
  assert.equal(job.state, "waiting-approval", JSON.stringify(job.need));
  assert.ok(seen.includes("PRESS_APPLY"), "its Apply was pressed");
  assert.equal(state.tabs.get(job.tabId).url, url, "the same page");
  assert.ok(form.fills.length >= 4);
});

await test("8.4 a form embedded in a frame is filled inside its frame", async () => {
  const employer = "https://careers.acme.example/jobs/3";
  const embedded = "https://job-boards.greenhouse.io/embed/job_app?for=acme&token=3";
  const form = applyPage({ url: embedded, steps: [basicFields()] });
  const toFrame = [];
  pages.set(employer, async (m, tab, frameId) => {
    toFrame.push([m.type, frameId]);
    return frameId === 7 ? form.answer(m) : undefined;
  });
  const before = state.framesOf;
  state.framesOf = (tab) =>
    tab.url === employer
      ? [
          { frameId: 0, parentFrameId: -1, url: employer },
          { frameId: 7, parentFrameId: 0, url: embedded }
        ]
      : before(tab);
  await apply(3, employer, { kind: "unknown", host: "careers.acme.example" });
  const job = await settled(3);
  assert.equal(job.state, "waiting-approval");
  assert.ok(form.fills.length >= 4, "filled");
  assert.ok(toFrame.filter(([t]) => t === "APPLY_FILL").every(([, f]) => f === 7), "every fill went to the frame");
  assert.equal(job.frameId, 7);
  state.framesOf = before;
});

await test("8.4 apply by email goes to Needs you with the address, a drafted message and the files", async () => {
  posting("https://hipo.example/posting/4", { find: { kind: "email", email: "jobs@firm4.example" } });
  await apply(4, "https://hipo.example/posting/4", { kind: "email", host: null, email: "jobs@firm4.example" });
  const job = await settled(4);
  assert.equal(job.need.kind, "email");
  assert.equal(job.need.email.to, "jobs@firm4.example");
  assert.equal(job.need.email.subject, "Application: Engineer 4 — Firm 4");
  assert.equal(job.need.email.body, "Dear team, I would like to apply.");
  assert.deepEqual(job.need.files.map((f) => f.url.split("/").pop()), ["resume.pdf", "resume.docx", "cover.pdf"]);
  assert.equal(hadUrl(/posting\/4/), false, "nothing was opened");
});

await test("8.4 LinkedIn and Indeed are never followed", async () => {
  posting("https://builtin.example/posting/5", { find: { kind: "link", url: "https://www.linkedin.com/jobs/view/5" } });
  await apply(5, "https://builtin.example/posting/5", { kind: "unknown", host: "builtin.example" });
  const job = await settled(5);
  assert.equal(job.need.kind, "excluded");
  assert.match(job.need.reason, /linkedin\.com is never applied through/);
  assert.equal(hadUrl(/linkedin\.com/), false, "no tab ever went there");

  await apply(6, "https://builtin.example/posting/6", { kind: "excluded", host: "indeed.com", url: "https://indeed.com/viewjob?jk=6" });
  assert.equal((await settled(6)).need.kind, "excluded");
  assert.equal(hadUrl(/indeed\.com/), false);
});

await test("8.4 no form after the posting and its Apply: Needs you, no application form found", async () => {
  posting("https://firstengineer.example/posting/7", { find: { kind: "link", url: "https://firm7.example/careers" } });
  pages.set("https://firm7.example/careers", async (m) => (m.type === "APPLY_PING" ? { ok: true, kit: true } : m.type === "APPLY_SCAN" ? { ok: true, fields: [], hasForm: false, steps: {}, validation: [], situation: null } : undefined));
  await apply(7, "https://firstengineer.example/posting/7", { kind: "unknown", host: "firstengineer.example" });
  const job = await settled(7);
  assert.equal(job.need.kind, "no-form");
  assert.equal(job.need.reason, "no application form found");
});

await test("8.4 a site BidBot may not read is named, with where to allow it", async () => {
  const form = applyPage({ url: "https://careers.private.example/apply/8", steps: [basicFields()] });
  pages.set(form.url, async (m) => (m.type === "APPLY_PING" ? undefined : form.answer(m)));
  const permitted = state.permitted;
  state.permitted = (origin) => !origin.includes("private.example");
  const injected = state.executeScript.length;
  await apply(8, form.url, { kind: "unknown", host: "careers.private.example" });
  const job = await settled(8);
  assert.equal(job.need.kind, "no-form");
  assert.match(job.need.reason, /may not read careers\.private\.example: allow filling on other sites under Settings → Applying/);
  assert.equal(state.executeScript.length, injected, "nothing was injected without permission");
  state.permitted = permitted;
});

await test("8.4 a page with the kit missing gets it injected into the frame that needs it", async () => {
  let injected = false;
  const form = applyPage({ url: "https://apply.workable.example/j/9", steps: [basicFields()] });
  pages.set(form.url, async (m) => (m.type === "APPLY_PING" && !injected ? undefined : form.answer(m)));
  const run = chrome.scripting.executeScript;
  chrome.scripting.executeScript = async (opts) => {
    if (opts.target.tabId && opts.files?.includes("content-apply-kit.js")) injected = true;
    return run(opts);
  };
  await apply(9, form.url, { kind: "unknown", host: "apply.workable.example" });
  const job = await settled(9);
  assert.equal(job.state, "waiting-approval");
  const call = state.executeScript.find((x) => x.files?.includes("content-apply-kit.js"));
  assert.deepEqual(call.target.frameIds, [0]);
  assert.deepEqual(call.files, ["pagecheck.js", "applylink.js", "content-apply-kit.js"]);
  chrome.scripting.executeScript = run;
});

await test("8.4 a posting that needs the person first (apply by phone, sign in to apply): Needs you with the reason, nothing pressed", async () => {
  const phone = "https://bestjobs.example/posting/10";
  const seenPhone = posting(phone);
  const reason = 'this job takes applications by phone ("Apply by phone")';
  await apply(10, phone, { kind: "person", host: "bestjobs.example", url: phone, email: null, need: "no-form", reason });
  const byPhone = await settled(10);
  assert.equal(byPhone.state, "needs-you");
  assert.deepEqual([byPhone.need.kind, byPhone.need.reason], ["no-form", reason]);
  assert.ok(!seenPhone.includes("PRESS_APPLY"), "nothing pressed");

  // Found on the page when the run did not record it.
  const signin = "https://glassdoor.example/posting/11";
  const seenSignin = posting(signin, {
    find: { kind: "person", need: "signin", reason: 'the board asks you to sign in to apply ("Sign in to apply")', label: "Sign in to apply" }
  });
  await apply(11, signin, { kind: "unknown", host: "glassdoor.example" });
  const job = await settled(11);
  assert.equal(job.state, "needs-you");
  assert.equal(job.need.kind, "signin");
  assert.match(job.need.reason, /sign in to apply/);
  assert.ok(seenSignin.includes("FIND_APPLY") && !seenSignin.includes("PRESS_APPLY"), "asked, never pressed");
});

done();
