// A board that shows a bot check or a sign-in wall (task 4.1): every board's
// script reports it in PING and FEED_STATUS and reads nothing; the worker ends
// that step as blocked and the plan goes on; nothing on the page is clicked.
import assert from "node:assert/strict";
import {
  test, done, until, createChrome, createNetwork, loadWorker, quiet,
  fakeBoards, fakePostings, card, modelAnswer, openaiReturning, profile
} from "./harness.mjs";
import { startBrowser } from "./browser.mjs";

const browser = await startBrowser();
const SCRIPTS = ["workplace.js", "pagecheck.js", "content-glassdoor.js"];

async function board(fixture) {
  const page = await browser.newPage(`/test/fixtures/blocked/${fixture}`);
  await page.inject(...SCRIPTS);
  return page;
}

try {
  await test("4.1 a Cloudflare interstitial reads as a bot check, in PING and FEED_STATUS", async () => {
    const page = await board("cloudflare.html");
    const ping = await page.deliver({ type: "PING" });
    assert.equal(ping.blocked.kind, "challenge");
    assert.equal(ping.blocked.why, "Cloudflare check");
    const start = await page.deliver({ type: "START_STREAM", options: { autoScroll: true } });
    assert.equal(start.blocked.kind, "challenge");
    const sent = await page.sent();
    const status = sent.filter((m) => m.type === "FEED_STATUS").at(-1).status;
    assert.equal(status.harvestComplete, true);
    assert.equal(status.blocked.kind, "challenge");
    assert.equal(sent.filter((m) => m.type === "JOB_FOUND").length, 0);
    assert.deepEqual(await page.clicks(), [], "nothing on the page is clicked");
    assert.deepEqual(page.problems, []);
  });

  await test("4.1 a Glassdoor sign-in wall reads as sign-in required; Show more jobs is not pressed", async () => {
    const page = await board("glassdoor-signin.html");
    const start = await page.deliver({ type: "START_STREAM", options: { autoScroll: true } });
    assert.deepEqual(start.blocked, { kind: "signin", why: "a sign-in box over the page" });
    await new Promise((r) => setTimeout(r, 300));
    const sent = await page.sent();
    assert.equal(sent.filter((m) => m.type === "JOB_FOUND").length, 0, "no card read through the wall");
    assert.equal(await page.run(() => document.querySelector('[data-test="load-more"]').dataset.pressed ?? null), null);
    assert.deepEqual(await page.clicks(), []);
  });

  await test("4.1 the same page without the wall is read as before", async () => {
    const page = await board("glassdoor-results.html");
    assert.equal((await page.deliver({ type: "PING" })).blocked, null);
    await page.deliver({ type: "START_STREAM", options: { autoScroll: false } });
    await until(async () => (await page.sent()).filter((m) => m.type === "JOB_FOUND").length === 2, "two cards");
    const status = (await page.sent()).filter((m) => m.type === "FEED_STATUS").at(-1).status;
    assert.equal(status.blocked, null);
  });

  await test("4.1 a sign-up prompt that can be closed is not a wall", async () => {
    const page = await board("glassdoor-prompt.html");
    assert.equal((await page.deliver({ type: "PING" })).blocked, null);
  });
} finally {
  await browser.close();
}

// ---- the worker: the plan goes on past a blocked board ----------------------------

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
net.openai = openaiReturning(modelAnswer());
state.local.profile = { ...profile("EU"), apiKey: "sk-test" };
state.local.savedProfiles = { "EU full stack": profile("EU") };
let worker = await loadWorker(state);

fakeBoards(state, () => worker, {
  cards: (title, source) => (source === "ejobs" ? [] : [card(source, 7, "Backend Engineer")]),
  blocked: (title, source) => (source === "ejobs" ? { kind: "challenge", why: "Cloudflare check" } : null)
});
fakePostings(state);

await test("4.1 a blocked board ends its step as blocked; the next step runs; its tab stays open", async () => {
  const r = await worker.call({
    type: "SAVE_PLAN",
    plan: {
      name: "Two boards",
      enabled: false,
      steps: [
        { source: "ejobs", titles: ["engineer"], profile: "EU full stack" },
        { source: "hipo", titles: ["engineer"], profile: "EU full stack" }
      ]
    }
  });
  assert.equal(r.ok, true, r.error);
  await worker.call({ type: "RUN_PLAN", id: r.plan.id });
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === 1, "the plan to end", 10000);
  const [entry] = (await worker.call({ type: "GET_HISTORY" })).history;
  assert.equal(entry.outcome, "done");
  assert.equal(entry.pairs[0].blocked, "bot check — Cloudflare check");
  assert.equal(entry.pairs[1].blocked, null);
  assert.equal(entry.pairs[1].saved, 1, "the next step ran");
  const ejobsTab = [...state.tabs.values()].find((t) => t.url.includes("ejobs.ro"));
  assert.ok(ejobsTab, "the blocked board's tab is left open");
});

done();
