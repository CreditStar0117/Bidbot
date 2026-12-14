// Where saved jobs apply (task 7.2): each saved job's apply host is recorded
// in the run history — the posting's Apply link, else the posting's own host —
// and the history groups saved jobs by it, which orders the adapter waves.
import assert from "node:assert/strict";
import * as Auto from "../automation.js";
import { startBrowser } from "./browser.mjs";
import {
  test, done, until, createChrome, createNetwork, loadWorker, quiet,
  fakeBoards, fakePostings, card, modelAnswer, openaiReturning, profile
} from "./harness.mjs";

// ---- the Apply control on a page ------------------------------------------------

const browser = await startBrowser({ port: 9334 });
try {
  const page = await browser.newPage();
  const find = async (file) => {
    await page.goto(`/test/fixtures/applylink/${file}`);
    await page.inject("applylink.js");
    return page.deliver({ type: "FIND_APPLY" });
  };

  await test("7.2 an Apply button with nowhere to go applies on the board", async () => {
    const r = await find("board-button.html");
    assert.equal(r.kind, "board");
    assert.equal(r.label, "Apply");
    assert.equal(Auto.applyTarget(r, `${browser.origin}/test/fixtures/applylink/board-button.html`).host, "127.0.0.1");
  });

  await test("7.2 “Apply on company site” links out, and the target names its host", async () => {
    const r = await find("link-out.html");
    assert.equal(r.kind, "link");
    const t = Auto.applyTarget(r, "https://builtin.com/job/backend/1");
    assert.deepEqual(t, { kind: "link", host: "acme.wd3.myworkdayjobs.com", url: r.url, email: null });
  });

  await test("7.2 an address with “trimită CV-ul la adresa” is apply by email; so is a mailto beside “send your CV”", async () => {
    const ro = await find("email-ro.html");
    assert.deepEqual([ro.kind, ro.email], ["email", "recrutare@firma-exemplu.ro"]);
    const mail = await find("mailto.html");
    assert.deepEqual([mail.kind, mail.email], ["email", "jobs@acme.example"]);
    assert.equal(Auto.applyTarget(mail, "https://x.example/1").host, "email");
  });

  await test("7.2 LinkedIn is recorded as excluded; a page with no Apply control says none", async () => {
    const li = await find("linkedin.html");
    assert.equal(Auto.applyTarget(li, "https://himalayas.app/jobs/1").kind, "excluded");
    const none = await find("nothing.html");
    assert.equal(none.kind, "none", "a press address and a “how we hire” link are not an Apply control");
    assert.deepEqual(Auto.applyTarget(none, "https://hipo.ro/job/9"), { kind: "unknown", host: "hipo.ro", url: "https://hipo.ro/job/9", email: null });
  });

  await test("7.2 nothing on the page is clicked", async () => {
    assert.deepEqual(await page.clicks(), []);
  });
  for (const p of page.problems) console.log(`     page: ${p}`);
} finally {
  await browser.close();
}

// ---- the history ---------------------------------------------------------------------

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
net.openai = openaiReturning(modelAnswer());
state.local.profile = { ...profile("EU"), apiKey: "sk-test" };
state.local.savedProfiles = { "Ana EU": profile("EU") };
let worker = await loadWorker(state);

const where = {
  1: { kind: "link", url: "https://job-boards.greenhouse.io/acme/jobs/1" },
  2: { kind: "link", url: "https://jobs.lever.co/beta/2/apply" },
  3: { kind: "link", url: "https://boards.greenhouse.io/gamma/jobs/3" },
  4: { kind: "email", email: "hr@delta.example" },
  5: { kind: "board" },
  6: { kind: "link", url: "https://job-boards.greenhouse.io/eps/jobs/6" }
};
fakeBoards(state, () => worker, {
  cards: () => [1, 2, 3, 4, 5, 6].map((n) => card("bestjobs", n, "Engineer", `Co ${n}`))
});
fakePostings(state, { apply: (url) => where[url.split("/").pop()] });
// Co 6 is already applied to: a duplicate, not saved, so not counted.
net.backend["/get-item"] = (body) =>
  body.company === "Co 6" ? { status: 200, json: { code: 200, msg: "already exist" } } : { status: 200, json: { code: 401, msg: "not exist" } };

await test("7.2 the history groups saved jobs by the host they apply on", async () => {
  const r = await worker.call({
    type: "SAVE_PLAN",
    plan: { name: "Hosts", enabled: false, steps: [{ source: "bestjobs", titles: ["engineer"], profile: "Ana EU" }] }
  });
  assert.equal((await worker.call({ type: "RUN_PLAN", id: r.plan.id })).ok, true);
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === 1, "the plan to end", 10000);
  const [entry] = (await worker.call({ type: "GET_HISTORY" })).history;
  assert.deepEqual(entry.applyHosts, {
    "job-boards.greenhouse.io": 1,
    "jobs.lever.co": 1,
    "boards.greenhouse.io": 1,
    email: 1,
    "bestjobs.example": 1
  });
  assert.deepEqual(entry.pairs[0].applyHosts, entry.applyHosts);
  // The job carries where it applies, for the locator.
  const job = state.local.jobs.find((j) => j.company === "Co 2");
  assert.deepEqual(job.detail.apply, { kind: "link", host: "jobs.lever.co", url: "https://jobs.lever.co/beta/2/apply", email: null });
});

await test("7.2 summed across runs, most first", () => {
  const totals = Auto.applyHostTotals([
    { applyHosts: { "jobs.lever.co": 2, "job-boards.greenhouse.io": 5 } },
    { applyHosts: { "jobs.lever.co": 4, email: 1 } },
    {}
  ]);
  assert.deepEqual(totals, [["jobs.lever.co", 6], ["job-boards.greenhouse.io", 5], ["email", 1]]);
});

done();
