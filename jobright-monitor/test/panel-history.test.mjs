// Run history in the real panel (task 6.1): after a stubbed plan, its entry
// lists every step and title with counts and reasons; a clicked notification
// (SHOW_RUN) opens the panel on that entry.
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { test, done } from "./harness.mjs";
import { openPanel, PAGE_HELPERS } from "./panel.mjs";

const panel = await openPanel();
const shots = process.env.BIDBOT_SHOTS || os.tmpdir();

const at = (h, m = 0) => new Date(2026, 11, 14, h, m).getTime();
const counts = (c) => ({ cards: 0, accepted: 0, duplicates: 0, notRemote: 0, generated: 0, regenerated: 0, saved: 0, held: 0, failed: 0, retries: 0, capped: 0, reasons: [], profiles: {}, ...c });
const history = [
  {
    id: "r_morning",
    kind: "plan",
    planName: "Morning EU",
    slot: at(8, 30),
    manual: false,
    startedAt: at(8, 30),
    endedAt: at(9, 12),
    outcome: "done",
    reason: null,
    tokens: { prompt: 30000, completion: 12000, total: 42000 },
    capReached: [],
    applyHosts: { "job-boards.greenhouse.io": 6, "jobs.lever.co": 3, email: 1 },
    pairs: [
      { step: 1, source: "ejobs", title: "software engineer", profile: "EU full stack", startedAt: at(8, 30), endedAt: at(8, 50), ...counts({ cards: 18, accepted: 9, duplicates: 4, generated: 9, regenerated: 1, saved: 8, held: 1, reasons: [{ kind: "held", title: "Backend Engineer", company: "Acme", reason: "Deloitte: 4 bullets, expected 5" }] }) },
      { step: 1, source: "ejobs", title: "backend engineer", profile: "EU full stack", startedAt: at(8, 50), endedAt: at(9, 5), ...counts({ cards: 7, accepted: 3, generated: 3, saved: 2, failed: 1, retries: 2, reasons: [{ kind: "failed", title: "Go Engineer", company: "Beta", reason: "HTTP 503 — overloaded — tried 4 times; left for a later run" }] }) },
      { step: 2, source: "hipo", title: "data engineer", profile: "route by title", startedAt: at(9, 5), endedAt: at(9, 5), blocked: "bot check — a Cloudflare challenge", ...counts({}) }
    ]
  },
  { id: "r_missed", kind: "plan", planName: "Lunch", slot: at(13, 30), manual: false, startedAt: at(16), endedAt: at(16), outcome: "missed", reason: "Chrome was closed or asleep for more than 120 minutes after the slot", tokens: { prompt: 0, completion: 0, total: 0 }, pairs: [] }
];

try {
  await panel.run(new Function(`return (async () => { ${PAGE_HELPERS} })()`));

  await test("6.1 the entry lists every step and title with its counts and reasons", async () => {
    const r = await panel.run(async (entries) => {
      const { $, until, text } = window.h;
      await until(() => /Idle|from the last run/.test(text($("status"))));
      window.__storage.history = entries;
      $("openSettings").click();
      $("subtab-automation").click();
      await until(() => $("runHistory").children.length === 2);
      const items = [...$("runHistory").children];
      items[0].querySelector("summary").click();
      return {
        summaries: items.map((li) => text(li.querySelector("summary"))),
        pairs: [...items[0].querySelectorAll(".run-pairs > li")].map(text),
        body: [...items[0].querySelectorAll(".run-body > p")].map(text),
        hostSummary: text($("applyHostSummary")),
        empty: !$("runHistoryEmpty").hidden
      };
    }, history);
    assert.equal(r.empty, false);
    assert.match(r.summaries[0], /Morning EU done\s*10 saved, 1 held, Hipo blocked$/);
    assert.match(r.summaries[1], /Lunch missed\s*Chrome was closed or asleep/);
    assert.equal(r.pairs.length, 3);
    assert.ok(r.body.includes("Saved jobs apply on: job-boards.greenhouse.io 6 · jobs.lever.co 3 · by email 1"), r.body.join("\n"));
    assert.equal(r.hostSummary, "Saved jobs by where they apply, across these runs: job-boards.greenhouse.io 6 · jobs.lever.co 3 · by email 1");
    assert.match(r.pairs[0], /^Step 1 · eJobs · “software engineer” — EU full stack/);
    assert.match(r.pairs[0], /18 cards · 9 new · 4 already applied · 9 written · 1 written again · 8 saved · 1 held/);
    assert.match(r.pairs[0], /held · Backend Engineer \(Acme\): Deloitte: 4 bullets, expected 5/);
    assert.match(r.pairs[1], /7 cards · 3 new · 3 written · 2 saved · 1 failed · 2 retries/);
    assert.match(r.pairs[1], /tried 4 times; left for a later run/);
    assert.match(r.pairs[2], /^Step 2 · Hipo · “data engineer”/);
    assert.match(r.pairs[2], /Blocked: bot check — a Cloudflare challenge/);
    assert.ok(r.body.some((p) => p === "OpenAI tokens: 42,000 (30,000 in, 12,000 out)"), r.body.join(" | "));
    assert.ok(r.body.some((p) => /^In all: 25 cards · 12 new/.test(p)), r.body.join(" | "));
  });

  await test("6.4 a clicked notification opens the panel on its entry", async () => {
    const r = await panel.run(async () => {
      const { $, until } = window.h;
      $("closeSettings").click();
      window.__session.showRun = "r_missed";
      await chrome.runtime.sendMessage({ type: "SHOW_RUN", id: "r_missed" });
      const li = await until(() => $("runHistory").querySelector('li.focus[data-id="r_missed"]'));
      return {
        focused: !!li,
        open: li && li.querySelector("details").open,
        onAutomation: !$("subpane-automation").hidden,
        taken: window.__session.showRun === undefined
      };
    });
    assert.deepEqual(r, { focused: true, open: true, onAutomation: true, taken: true });
  });

  await test("11.8 the entry counts the applications and lists each one's outcome", async () => {
    const applied = {
      ...history[0],
      id: "r_apply",
      planName: "Evening EU",
      applications: [
        { id: "j1", title: "Data Engineer", company: "Acme", host: "jobs.lever.co", outcome: "confirmed", reason: null },
        { id: "j2", title: "Backend Engineer", company: "Beta", host: "boards.greenhouse.io", outcome: "needs-you", reason: "sign-in: the site asks you to sign in" },
        { id: "j3", title: "Go Engineer", company: "Gamma", host: "apply.workable.com", outcome: "waiting-approval", reason: null },
        { id: "j4", title: "SRE", company: "Delta", host: "jobs.ashbyhq.com", outcome: "closed", reason: "no longer accepting applications" }
      ],
      applyCapReached: [{ applicant: "Ana", cap: 40, at: at(9) }]
    };
    const r = await panel.run(async (entries) => {
      const { $, until, text } = window.h;
      window.__storage.history = entries;
      $("openSettings").click();
      $("subtab-automation").click();
      const li = await until(() => $("runHistory").querySelector('li[data-id="r_apply"]'));
      li.querySelector("summary").click();
      return {
        summary: text(li.querySelector("summary")),
        head: text(li.querySelector(".run-apps-head")),
        apps: [...li.querySelectorAll(".run-apps > li")].map((x) => x.innerText.replace(/\s+/g, " ").trim()),
        outcomes: [...li.querySelectorAll(".run-app-outcome")].map((s) => s.className),
        body: [...li.querySelectorAll(".run-body > p")].map(text)
      };
    }, [applied, ...history]);
    assert.match(r.summary, /Evening EU done\s*10 saved, 1 held, 1 applied, 1 need you, 1 waiting for approval, Hipo blocked, application cap reached for Ana$/);
    assert.equal(r.head, "Applications (4)");
    assert.deepEqual(r.apps, [
      "applied Data Engineer (Acme) · jobs.lever.co",
      "needs you Backend Engineer (Beta) · boards.greenhouse.io sign-in: the site asks you to sign in",
      "waiting for approval Go Engineer (Gamma) · apply.workable.com",
      "closed SRE (Delta) · jobs.ashbyhq.com no longer accepting applications"
    ]);
    assert.ok(r.outcomes[0].includes("confirmed") && r.outcomes[1].includes("needs-you"));
    assert.ok(r.body.includes("Application cap of 40 reached for Ana"), r.body.join(" | "));
  });

  await panel.shot(path.join(shots, "bidbot-history.png"));
  await test("6.x no errors in the page", async () => {
    assert.deepEqual(panel.problems, []);
  });
} finally {
  await panel.close();
}
done();
