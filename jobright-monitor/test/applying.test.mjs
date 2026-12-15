// The application queue in the real worker (tasks 11.1 and 11.3): saved jobs
// from a step with Apply on join the queue, held ones wait, the plan ends
// after its last application, a restart mid-fill starts the job again, and a
// job is never submitted twice. A video answer is left to the person (9.3).
import assert from "node:assert/strict";
import {
  test, done, until, sleep, createChrome, createNetwork, loadWorker, quiet,
  fakeBoards, fakePostings, card, modelAnswer, openaiReturning, profile,
  applyPage, applyBackend, basicFields, applicantDetails
} from "./harness.mjs";

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
net.openai = openaiReturning(modelAnswer());

state.local.profile = { ...profile("EU", applicantDetails), apiKey: "sk-test" };
state.local.savedProfiles = { "EU full stack": profile("EU", applicantDetails) };

// Postings link out to an ATS page per job.
const atsUrl = (n) => `https://ats.example/jobs/${n}/apply`;
const pages = new Map();
fakeBoards(state, () => worker, { cards: (title) => boardCards[title] });
fakePostings(state, { apply: (url) => ({ kind: "link", url: atsUrl(url.split("/").pop()) }) });
const previous = state.pageFor;
state.pageFor = (url, tab) => {
  const page = pages.get(url);
  return page ? (m, t, frameId) => page.answer(m, t, frameId) : previous(url, tab);
};

// Company 2's record waits for review.
const db = applyBackend(net, { saveStatus: (body) => (body.company === "Company 2" ? "pending" : "saved") });

const boardCards = {
  "software engineer": [card("ejobs", 1, "Software Engineer"), card("ejobs", 2, "Backend Engineer"), card("ejobs", 3, "Data Engineer")]
};

let worker = await loadWorker(state);
const applying = () => state.local.applying || { jobs: [], held: [] };
const jobFor = (recordId) => applying().jobs.find((j) => j.recordId === recordId);

// ---- 11.1 the queue in a plan's run -------------------------------------------

let releaseThird;
pages.set(atsUrl(1), applyPage({ url: atsUrl(1), steps: [basicFields()] }));
pages.set(
  atsUrl(3),
  applyPage({
    url: atsUrl(3),
    steps: [basicFields()],
    // The last application is slow: the plan has to wait for it.
    hold: (m, page) => (m.type === "APPLY_FILL" && !page.fills.length ? new Promise((r) => (releaseThird = r)) : null)
  })
);

await test("11.1 three saved jobs, one held: the queue has two, in their own unfocused window", async () => {
  const saved = await worker.call({
    type: "SAVE_PLAN",
    plan: { name: "Morning EU", enabled: false, steps: [{ source: "ejobs", titles: ["software engineer"], profile: "EU full stack", cap: 10 }] }
  });
  assert.equal(saved.ok, true, saved.error);
  assert.equal(saved.plan.steps[0].apply, true, "Apply is on for the step");
  const started = await worker.call({ type: "RUN_PLAN", id: saved.plan.id });
  assert.equal(started.ok, true, started.error);

  await until(() => applying().jobs.length === 2 && applying().held.length === 1, "two queued and one held", 20000);
  assert.deepEqual(applying().held.map((j) => j.company), ["Company 2"]);
  assert.equal(applying().held[0].state, "held");
  const win = [...state.windows.values()].find((w) => w.id === applying().windowId);
  assert.ok(win, "the application window was made");
  assert.equal(win.focused, false, "it never takes the focus");
});

await test("11.1 the plan ends only after its last application", async () => {
  await until(() => jobFor(1)?.state === "waiting-approval", "the first application filled", 20000);
  await until(() => releaseThird, "the third application to be filling", 20000);
  await sleep(300);
  assert.equal(jobFor(3).state, "filling");
  assert.equal((await worker.call({ type: "GET_HISTORY" })).history.length, 0, "the plan is still running");
  assert.equal(state.session.planRun?.status, "running");

  releaseThird();
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === 1, "the plan to end", 20000);
  assert.equal(jobFor(3).state, "waiting-approval");
  const entry = (await worker.call({ type: "GET_HISTORY" })).history[0];
  assert.deepEqual(entry.applications.map((a) => a.outcome).sort(), ["waiting-approval", "waiting-approval"]);
  const note = state.notifications.find((n) => n.id === `run:${entry.id}`);
  assert.match(note.message, /3 saved, 0 held, 0 applied, 0 need you, 2 waiting for approval/);
});

await test("11.1 a supervised form is filled from the profile, never submitted on its own", async () => {
  const page = pages.get(atsUrl(1));
  const filled = Object.fromEntries(page.fills.map((f) => [f.question, f.value]));
  assert.equal(filled["First name"], "Anastasia");
  assert.equal(filled["Last name"], "Popescu");
  assert.equal(filled.Email, "anastasia.p@mail.example");
  assert.equal(filled["Resume/CV"].name, "Anastasia_Popescu_Resume.pdf");
  assert.equal(Buffer.from(filled["Resume/CV"].base64, "base64").toString(), "%PDF-1.4 resume.pdf of #1", "the record's own bytes");
  assert.equal(page.submits, 0);
  assert.equal(jobFor(1).mode, "supervised", "a host with no adapter is supervised");
});

await test("11.2 Approve focuses the tab, then BidBot submits and keeps a receipt", async () => {
  const page = pages.get(atsUrl(1));
  const job = jobFor(1);
  const r = await worker.call({ type: "APPLY_APPROVE", id: job.id });
  assert.equal(r.ok, true, r.error);
  await until(() => jobFor(1).state === "confirmed", "the approved job to be confirmed", 20000);
  assert.ok(state.windowUpdates.some((u) => u.id === job.windowId || u.focused === true), "the window was focused");
  assert.equal(page.submits, 1);
  const receipt = db.receipts.find((x) => x.record_id === 1 && x.outcome === "confirmed");
  assert.ok(receipt, "a receipt was sent");
  assert.equal(receipt.submitted_by, "person", "submitted after the person's Approve");
  assert.equal(receipt.mode, "supervised");
  assert.equal(receipt.confirmation, "Thank you for applying");
  assert.match(receipt.screenshot, /^data:image\/png;base64,/);
  assert.deepEqual(
    receipt.fields.map((f) => [f.question, f.answer, f.source]),
    [
      ["Resume/CV", "Anastasia_Popescu_Resume.pdf", "record"],
      ["First name", "Anastasia", "details"],
      ["Last name", "Popescu", "details"],
      ["Email", "anastasia.p@mail.example", "details"]
    ]
  );
  assert.deepEqual(receipt.files, [{ name: "Anastasia_Popescu_Resume.pdf", type: "application/pdf", which: "resume" }]);
  assert.equal(db.records[1].apply_status, "applied");
});

await test("11.1 a held record joins the queue once it is approved in the dashboard", async () => {
  const held = applying().held[0];
  pages.set(atsUrl(2), applyPage({ url: atsUrl(2), steps: [basicFields()] }));
  db.records[held.recordId].status = "saved";
  await worker.fireAlarm("apply-watchdog");
  await until(() => jobFor(held.recordId)?.state === "waiting-approval", "the approved record to be applied", 20000);
  assert.equal(applying().held.length, 0);
});

// ---- 11.1 a restart while filling ----------------------------------------------

// A saved job in the list, applied by hand from the Job bid pane.
function listJob(n, extra = {}) {
  const href = `https://ejobs.example/posting/${n}`;
  db.records[n] = { id: n, status: "saved", apply_status: "none", ...(extra.record || {}) };
  const job = {
    key: href,
    href,
    title: `Engineer ${n}`,
    company: `Firm ${n}`,
    source: "ejobs",
    detail: {
      ok: true,
      descriptionText: "Build data pipelines in Python and Kafka.",
      resume: { ok: true, html: "<h1>Ana</h1><p>Python, Kafka</p>", coverletter: "Dear team, I would like to apply." },
      save: { ok: true, id: n, recordStatus: "saved" },
      apply: { kind: "link", host: "ats.example", url: atsUrl(n) }
    }
  };
  state.local.jobs = [...(state.local.jobs || []).filter((j) => j.key !== href), job];
  return job;
}

await test("11.1 a restart while filling starts the job again from the posting, once", async () => {
  let stuck = true;
  const page = applyPage({
    url: atsUrl(40),
    steps: [basicFields()],
    hold: (m) => (m.type === "APPLY_FILL" && stuck ? new Promise(() => {}) : null)
  });
  pages.set(atsUrl(40), page);
  const job = listJob(40);
  const r = await worker.call({ type: "APPLY_JOB", key: job.key });
  assert.equal(r.ok, true, r.error);
  await until(() => page.messages.includes("APPLY_FILL"), "the fill to start", 20000);
  assert.equal(jobFor(40).state, "filling");

  // The worker dies mid-fill; the next one finds the job where it was left.
  stuck = false;
  worker = await loadWorker(state);
  await until(() => jobFor(40)?.state === "waiting-approval", "the job to be filled after the restart", 20000);
  assert.equal(jobFor(40).restarts, 1);
});

// ---- 11.3 never twice -------------------------------------------------------------

let offset = 0;
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + offset;
// Each automatic submission is a minute after the last.
const nextMinute = () => (offset += 61 * 1000);

await test("11.3 a restart while submitting never presses submit again", async () => {
  nextMinute();
  const page = applyPage({
    url: atsUrl(41),
    adapter: "test",
    steps: [basicFields()],
    // The press lands, and the worker dies before its answer comes back.
    hold: (m, p) => {
      if (m.type !== "APPLY_STEP" || m.which !== "submit") return null;
      p.submits++;
      p.submitted = true;
      return new Promise(() => {});
    }
  });
  pages.set(atsUrl(41), page);
  await worker.call({ type: "APPLY_JOB", key: listJob(41).key });
  await until(() => jobFor(41)?.state === "submitting", "the job to be submitting", 20000);
  await sleep(100);

  worker = await loadWorker(state);
  await until(() => jobFor(41)?.state === "confirmed", "the confirmation to be found", 20000);
  assert.equal(page.submits, 1, "pressed once, never again");
  assert.equal(page.presses.length, 0, "the new worker pressed nothing");
  assert.equal(db.records[41].apply_status, "applied");
  assert.equal(db.receipts.find((x) => x.record_id === 41).submitted_by, "bidbot");
});

await test("11.3 a restart while submitting with no confirmation goes to Needs you, not submitted again", async () => {
  nextMinute();
  const page = applyPage({
    url: atsUrl(42),
    adapter: "test",
    steps: [basicFields()],
    confirm: null,
    hold: (m, p) => {
      if (m.type !== "APPLY_STEP" || m.which !== "submit") return null;
      p.submits++;
      p.submitted = true;
      return new Promise(() => {});
    }
  });
  pages.set(atsUrl(42), page);
  await worker.call({ type: "APPLY_JOB", key: listJob(42).key });
  await until(() => jobFor(42)?.state === "submitting", "the job to be submitting", 20000);

  worker = await loadWorker(state);
  await until(() => jobFor(42)?.state === "needs-you", "the job to need the person", 20000);
  assert.equal(jobFor(42).need.kind, "not-confirmed");
  assert.match(jobFor(42).need.reason, /not submitted again/);

  // Continue only looks for the confirmation.
  const r = await worker.call({ type: "APPLY_CONTINUE", id: jobFor(42).id });
  assert.equal(r.ok, false);
  assert.match(r.error, /was not submitted again/);
  assert.equal(page.submits, 1);
  assert.equal(page.presses.length, 0);
  assert.ok(db.receipts.some((x) => x.record_id === 42 && x.outcome === "not-confirmed"), "the unconfirmed outcome is stored");
});

await test("11.3 a record already applied is skipped without opening anything", async () => {
  const page = applyPage({ url: atsUrl(43), steps: [basicFields()] });
  pages.set(atsUrl(43), page);
  const tabsBefore = state.nextTabId;
  await worker.call({ type: "APPLY_JOB", key: listJob(43, { record: { apply_status: "applied" } }).key });
  await until(() => jobFor(43)?.state === "already-applied", "the job to be skipped", 20000);
  assert.match(jobFor(43).reason, /already marked applied/);
  assert.equal(page.messages.length, 0, "the form was never read");
  assert.equal(state.nextTabId, tabsBefore, "no tab was opened");
});

await test("11.3 the site's already-applied message marks the record applied by the person", async () => {
  const page = applyPage({
    url: atsUrl(44),
    steps: [basicFields()],
    situation: { kind: "already-applied", reason: "You have already applied to this position" }
  });
  pages.set(atsUrl(44), page);
  await worker.call({ type: "APPLY_JOB", key: listJob(44).key });
  await until(() => jobFor(44)?.state === "already-applied", "the job to be marked", 20000);
  assert.equal(page.fills.length, 0, "nothing was filled");
  assert.equal(page.submits, 0, "nothing was submitted");
  assert.equal(db.records[44].apply_status, "applied");
  assert.equal(db.records[44].applied_by, "person");
});

await test("11.3 a site that turns the submission away as already applied ends the job as already applied, not confirmed", async () => {
  nextMinute();
  const page = applyPage({
    url: atsUrl(45),
    adapter: "test",
    steps: [basicFields()],
    // Recruitee's answer to a second application: "You've already applied
    // for this job. Thank you for your interest…"
    afterSubmit: () => ({ situation: { kind: "already-applied", reason: "You've already applied for this job" } })
  });
  pages.set(atsUrl(45), page);
  await worker.call({ type: "APPLY_JOB", key: listJob(45).key });
  await until(() => jobFor(45)?.state === "already-applied", "the job to end as already applied", 30000);
  assert.equal(page.submits, 1, "pressed once");
  assert.equal(jobFor(45).reason, "You've already applied for this job (said after submit was pressed)");
  assert.equal(db.records[45].apply_status, "applied");
  assert.ok(!db.receipts.some((x) => x.record_id === 45 && x.outcome === "confirmed"), "no confirmation was claimed");
});

await test("9.3 a required video answer goes to Needs you; once recorded in the tab, Continue carries on there", async () => {
  nextMinute();
  const video = { id: "v1", kind: "file", widget: "video", question: "Tell us about yourself in a short video", required: true };
  const page = applyPage({ url: atsUrl(46), adapter: "test", steps: [[...basicFields(), video]] });
  pages.set(atsUrl(46), page);
  await worker.call({ type: "APPLY_JOB", key: listJob(46).key });
  await until(() => jobFor(46)?.state === "needs-you", "the job to need the person", 20000);
  assert.equal(jobFor(46).need.kind, "question");
  assert.match(jobFor(46).need.reason, /asks for a video: record it in the tab, then press Continue/);
  assert.deepEqual(jobFor(46).need.questions.map((q) => [q.question, q.kind]), [[video.question, "file"]]);
  assert.ok(page.fills.some((f) => f.question === "Email"), "the rest of the form was filled");
  assert.equal(page.submits, 0);

  // The person records the video in the tab, then presses Continue.
  page.values.v1 = "video answer recorded";
  nextMinute();
  const r = await worker.call({ type: "APPLY_CONTINUE", id: jobFor(46).id });
  assert.equal(r.ok, true, r.error);
  await until(() => jobFor(46)?.state === "confirmed", "the job to be confirmed", 30000);
  assert.equal(page.submits, 1);
  assert.ok(!page.fills.some((f) => f.id === "v1"), "BidBot never filled the video");
});

await test("11.1 a job is queued once: Apply again on a queued record is refused", async () => {
  const r = await worker.call({ type: "APPLY_JOB", key: `https://ejobs.example/posting/44` });
  assert.equal(r.ok, false);
  assert.match(r.error, /already on the queue \(already-applied\)/);
});

done();
