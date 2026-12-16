// The Job bid pane in the real panel (tasks 9.4, 11.5 and 11.7), with the
// real worker and a stub collector: each situation is listed under Needs you
// with its reason; a question is answered and stored; apply by email shows
// its draft; Approve, the queue, the receipts, site modes and Apply by hand.
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { test, done } from "./harness.mjs";
import { openPanel, PAGE_HELPERS } from "./panel.mjs";

const now = Date.now();
const job = (n, state, extra = {}) => ({
  id: `a${n}`,
  key: `https://ejobs.example/posting/${n}`,
  recordId: n,
  title: `Engineer ${n}`,
  company: `Firm ${n}`,
  href: `https://ejobs.example/posting/${n}`,
  url: `https://ats${n}.example/apply`,
  host: `ats${n}.example`,
  state,
  fields: [],
  files: [],
  updatedAt: now - n * 1000,
  ...extra
});
const need = (n, kind, reason, extra = {}) => job(n, "needs-you", { tabId: 500 + n, need: { kind, reason, at: now - n * 1000, ...extra } });

// One job per situation of task 8.5, and the other Needs-you kinds.
const SITUATIONS = [
  ["signin", "a sign-in form where the application should be"],
  ["account", "the site wants an account created first"],
  ["challenge", "a reCAPTCHA checkbox"],
  ["code", "a verification code was asked for"],
  ["assessment", "an assessment on hackerrank.com"],
  ["excluded", "linkedin.com is never applied through"],
  ["language", 'the form is in "de", which BidBot does not read']
];

const seed = {
  profile: {
    region: "EU",
    applicant: "ana",
    model: "gpt-4o-mini",
    apFirstName: "Anastasia",
    apEmail: "anastasia.p@mail.example",
    storedAnswers: "Q: How did you hear about us?\nA: Job board"
  },
  jobs: [101, 102].map((n) => ({
    key: `https://hipo.example/posting/${n}`,
    href: `https://hipo.example/posting/${n}`,
    title: `Saved ${n}`,
    company: `Saved Co ${n}`,
    source: "hipo",
    detail: { ok: true, descriptionText: "x", resume: { ok: true, html: "<p>x</p>", coverletter: "Dear team", data: { SUMMARY: "Engineer.", SKILLS: ["Python"], EXPERIENCE: [["Acme", "Engineer", "Remote", "2020 – Present", "Built things"]] } }, save: { ok: true, id: n }, apply: { kind: "link", host: "jobs.lever.co" } }
  })),
  applying: {
    jobs: [
      ...SITUATIONS.map(([kind, reason], i) => need(i + 1, kind, reason)),
      need(20, "question", 'no answer for "Do you hold an active security clearance?"', {
        questions: [{ question: "Do you hold an active security clearance?", kind: "radio", options: ["Yes", "No"] }]
      }),
      need(22, "question", '"Tell us about yourself in a short video" asks for a video: record it in the tab, then press Continue', {
        questions: [{ question: "Tell us about yourself in a short video", kind: "file", options: [] }]
      }),
      need(21, "email", "apply by email to jobs@firm21.example", {
        email: { to: "jobs@firm21.example", subject: "Application: Engineer 21 — Firm 21", body: "Dear team, I would like to apply." },
        files: [
          { name: "Resume (PDF)", url: "http://localhost:4500/api/records/21/files/resume.pdf" },
          { name: "Cover letter (PDF)", url: "http://localhost:4500/api/records/21/files/cover.pdf" }
        ]
      }),
      job(30, "waiting-approval", { tabId: 530, mode: "supervised", fields: [{ question: "First name", answer: "Anastasia", kept: true }], files: [{ name: "Anastasia_Resume.pdf" }] }),
      job(31, "queued", { waitUntil: now + 86400000, capWait: true, reason: "today's application cap of 40 is reached — waits for tomorrow" }),
      job(32, "confirmed", { submittedBy: "bidbot", receiptId: 7, finishedAt: now - 60000, host: "flaky.example" })
    ],
    held: [job(33, "held", { reason: "the record waits for review in the dashboard" })],
    sites: { "flaky.example": { mode: "supervised", by: "breaker", failures: 0 } },
    lastSubmitAt: now - 60000,
    windowId: null,
    spareTabId: null,
    outbox: []
  }
};

// The collector, answered in the page: nothing reaches port 4500.
const before = `
  window.__seedStorage = ${JSON.stringify(seed)};
  window.__collector = [];
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, opts) => {
    const u = String(url && url.url || url);
    if (!u.startsWith("http://localhost:4500")) return realFetch(url, opts);
    window.__collector.push({ url: u, method: (opts && opts.method) || "GET", body: opts && opts.body ? JSON.parse(opts.body) : null });
    const json = (status, body) => ({ ok: status < 300, status, statusText: String(status), json: async () => body, text: async () => JSON.stringify(body) });
    const m = u.match(/\\/api\\/records\\/(\\d+)$/);
    if (m) return json(200, { record: { id: Number(m[1]), status: "saved", apply_status: "none" } });
    if (u.endsWith("/api/applications")) return json(201, { ok: true, application: { id: 99 } });
    return json(404, { ok: false, error: "not in the stub" });
  };
`;

const panel = await openPanel({ before, height: 2600 });
const shots = process.env.BIDBOT_SHOTS || os.tmpdir();

try {
  await panel.run(new Function(`return (async () => { ${PAGE_HELPERS} })()`));

  await test("11.5 each situation is listed under Needs you with its reason", async () => {
    const r = await panel.run(async () => {
      const { $, until } = window.h;
      $("tab-bid").click();
      await until(() => $("needsList").children.length >= 9);
      return [...$("needsList").children].map((li) => ({
        kind: li.dataset.kind,
        text: li.querySelector(".plan-summary").textContent,
        buttons: [...li.querySelectorAll("button")].map((b) => b.textContent)
      }));
    });
    const byKind = Object.fromEntries(r.map((x) => [x.kind, x]));
    const labels = { signin: "Sign-in required", account: "Account required", challenge: "Challenge", code: "Verification code", assessment: "Assessment", excluded: "Excluded site", language: "Language" };
    for (const [kind, reason] of SITUATIONS) {
      assert.ok(byKind[kind], `${kind} is listed`);
      assert.equal(byKind[kind].text, `${labels[kind]} — ${reason}`);
    }
    assert.deepEqual(byKind.signin.buttons, ["Open tab", "Continue", "Mark applied", "Dismiss"]);
    assert.deepEqual(byKind.excluded.buttons, ["Open tab", "Mark applied", "Dismiss"], "nothing to continue on an excluded site");
  });

  await test("11.5 apply by email: the address, the drafted message and the files", async () => {
    const r = await panel.run(async () => {
      const li = [...window.h.$("needsList").children].find((x) => x.dataset.kind === "email");
      return {
        to: li.querySelector(".apply-mailto").textContent,
        href: li.querySelector(".apply-mailto").getAttribute("href"),
        subject: li.querySelector(".apply-subject").textContent,
        body: li.querySelector(".apply-body").value,
        files: [...li.querySelectorAll(".apply-files a")].map((a) => [a.textContent, a.getAttribute("href")])
      };
    });
    assert.equal(r.to, "jobs@firm21.example");
    assert.match(r.href, /^mailto:jobs@firm21\.example\?subject=Application%3A%20Engineer%2021/);
    assert.equal(r.subject, "Subject: Application: Engineer 21 — Firm 21");
    assert.equal(r.body, "Dear team, I would like to apply.");
    assert.deepEqual(r.files.map((f) => f[0]), ["Resume (PDF)", "Cover letter (PDF)"]);
  });

  await test("9.4 a question is answered in the pane, stored on the profile, and the job goes on", async () => {
    const r = await panel.run(async () => {
      const { $, until, pick, text } = window.h;
      const li = [...$("needsList").children].find((x) => x.dataset.id === "a20");
      const select = li.querySelector("select.apply-answer");
      const options = [...select.options].map((o) => o.textContent);
      const remember = li.querySelector(".apply-remember").checked;
      pick(select, "No");
      li.querySelector('button[data-action="continue"]').click();
      await until(() => /Answer stored/.test(text($("applyStatus"))));
      return {
        options,
        remember,
        status: text($("applyStatus")),
        stored: window.__storage.profile.storedAnswers,
        personAnswer: window.__storage.applying.jobs.find((j) => j.id === "a20").personAnswers
      };
    });
    assert.deepEqual(r.options, ["Choose…", "Yes", "No"]);
    assert.equal(r.remember, true, "remember is on by default");
    assert.equal(r.status, "Answer stored; carrying on.");
    assert.match(r.stored, /Q: Do you hold an active security clearance\?\nA: No/);
    assert.match(r.stored, /Q: How did you hear about us\?\nA: Job board/, "the earlier answers stay");
    assert.deepEqual(Object.values(r.personAnswer), [{ question: "Do you hold an active security clearance?", answer: "No" }]);
  });

  await test("9.3 a video question under Needs you is recorded in the tab, not typed in the pane", async () => {
    const r = await panel.run(async () => {
      const li = [...window.h.$("needsList").children].find((x) => x.dataset.id === "a22");
      return {
        inputs: li.querySelectorAll(".apply-answer").length,
        question: li.querySelector(".apply-question").textContent,
        buttons: [...li.querySelectorAll("button")].map((b) => b.textContent)
      };
    });
    assert.equal(r.inputs, 0, "no box to type a video into");
    assert.equal(r.question, "Tell us about yourself in a short video — in the tab");
    assert.deepEqual(r.buttons, ["Open tab", "Continue", "Mark applied", "Dismiss"]);
  });

  await test("11.7 waiting for approval, the queue, the held record and the receipts", async () => {
    const r = await panel.run(async () => {
      const { $ } = window.h;
      const items = (id) => [...$(id).children].map((li) => li.textContent.replace(/\s+/g, " ").trim());
      return {
        approval: items("approvalList"),
        approveButtons: [...$("approvalList").querySelectorAll("button")].map((b) => b.textContent),
        queue: items("applyQueueList"),
        applied: items("appliedList"),
        receipt: $("appliedList").querySelector(".receipt-link")?.getAttribute("href"),
        summary: $("applySummary").textContent
      };
    });
    assert.equal(r.approval.length, 1);
    assert.match(r.approval[0], /Engineer 30 — Firm 30.*Filled — 1 field\(s\), 1 file\(s\)/);
    assert.deepEqual(r.approveButtons, ["Open tab", "Approve", "Dismiss"]);
    assert.ok(r.queue.some((t) => /Engineer 31.*Queued — today's application cap of 40 is reached — waits for tomorrow/.test(t)), r.queue.join("\n"));
    assert.ok(r.queue.some((t) => /Engineer 33.*Waits for review in the dashboard/.test(t)));
    assert.match(r.applied[0], /Engineer 32.*Applied by BidBot/);
    assert.equal(r.receipt, "http://localhost:4500/api/applications/7/view");
    assert.match(r.summary, /^Applications today: none yet · cap 40 per applicant · last submission /);
  });

  await test("11.7 site modes: the breaker's switch is shown, and a mode is changed", async () => {
    const r = await panel.run(async () => {
      const { $, until } = window.h;
      const li = [...$("siteModeList").children].find((x) => x.dataset.host === "flaky.example");
      const before = { text: li.textContent, mode: li.querySelector("select").value };
      const select = li.querySelector("select");
      select.value = "automatic";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await until(() => window.__storage.applying.sites["flaky.example"].mode === "automatic");
      return { before, after: window.__storage.applying.sites["flaky.example"], hosts: [...$("siteModeList").children].map((x) => x.dataset.host) };
    });
    assert.match(r.before.text, /flaky\.example · switched by three failures/);
    assert.equal(r.before.mode, "supervised");
    assert.equal(r.after.mode, "automatic");
    assert.equal(r.after.by, "person");
    assert.ok(r.hosts.includes("ats1.example"), "every site applied on is listed");
  });

  await test("11.7 Apply by hand puts a saved job on the queue", async () => {
    const r = await panel.run(async () => {
      const { $, until, text } = window.h;
      const keys = [...$("savedApplyList").children].map((li) => li.dataset.key);
      const li = [...$("savedApplyList").children].find((x) => x.dataset.key.endsWith("/102"));
      li.querySelector('button[data-action="apply"]').click();
      await until(() => /Queued/.test(text($("applyStatus"))));
      return { keys, queued: window.__storage.applying.jobs.find((j) => j.recordId === 102) };
    });
    assert.deepEqual(r.keys, ["https://hipo.example/posting/101", "https://hipo.example/posting/102"]);
    assert.ok(r.queued, "on the queue");
    assert.equal(r.queued.manual, true);
  });

  await test("11.7 Mark applied and Dismiss", async () => {
    const r = await panel.run(async () => {
      const { $, until } = window.h;
      const click = (kind, action) => [...$("needsList").children].find((x) => x.dataset.kind === kind).querySelector(`button[data-action="${action}"]`).click();
      click("assessment", "mark");
      await until(() => window.__storage.applying.jobs.find((j) => j.id === "a5").state === "confirmed");
      click("language", "dismiss");
      await until(() => window.__storage.applying.jobs.find((j) => j.id === "a7").state === "dismissed");
      const receipt = window.__collector.find((c) => c.url.endsWith("/api/applications") && c.body.record_id === 5);
      return { marked: window.__storage.applying.jobs.find((j) => j.id === "a5"), receipt: receipt?.body };
    });
    assert.equal(r.marked.submittedBy, "person");
    assert.equal(r.receipt.outcome, "confirmed");
    assert.equal(r.receipt.submitted_by, "person");
  });

  await test("11.6 the application cap is set in the Automation tab", async () => {
    const r = await panel.run(async () => {
      const { $, until, type } = window.h;
      $("openSettings").click();
      $("subtab-automation").click();
      await until(() => $("applyCap").value === "40");
      const shown = $("applyCap").value;
      type($("applyCap"), "25");
      await until(() => window.__storage.automation?.applyCap === 25);
      return { shown, saved: window.__storage.automation.applyCap };
    });
    assert.equal(r.shown, "40");
    assert.equal(r.saved, 25);
  });

  await panel.run(async () => {
    window.h.$("closeSettings").click();
    window.h.$("tab-bid").click();
  });
  await panel.shot(path.join(shots, "panel-bid.png"));
  assert.deepEqual(panel.problems.filter((p) => !/Failed to load resource/.test(p)), []);
} finally {
  await panel.close();
}

done();
