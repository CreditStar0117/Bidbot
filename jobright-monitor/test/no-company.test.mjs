// A card with no company, from any board. The collector requires a company for
// the duplicate check and for the save, so with saving on, such a job is
// dropped in the candidate filter: no resume is written, and nothing is
// posted that the collector would refuse. The run notes it as failed, with
// the reason.
import assert from "node:assert/strict";
import {
  test, done, until, createChrome, createNetwork, loadWorker, quiet,
  fakeBoards, fakePostings, card, modelAnswer, openaiReturning, profile
} from "./harness.mjs";

quiet();
const { chrome, state } = createChrome();
globalThis.chrome = chrome;
const net = createNetwork();
net.openai = openaiReturning(modelAnswer());
state.local.profile = { ...profile("EU"), apiKey: "sk-test" };
state.local.savedProfiles = { "Ana EU": profile("EU") };
const worker = await loadWorker(state);

fakeBoards(state, () => worker, {
  cards: () => [
    card("bestjobs", 1, "Senior Software Engineer", "Cloud Hero"),
    card("bestjobs", 2, "Full-Stack Software Engineer – Remote", null),
    card("bestjobs", 3, "Senior Software Engineer", "  ")
  ]
});
fakePostings(state);

await test("a job with no company is dropped before a resume is written for it", async () => {
  const r = await worker.call({
    type: "SAVE_PLAN",
    plan: { name: "No company", enabled: false, steps: [{ source: "bestjobs", titles: ["engineer"], profile: "Ana EU" }] }
  });
  assert.equal((await worker.call({ type: "RUN_PLAN", id: r.plan.id })).ok, true);
  await until(async () => (await worker.call({ type: "GET_HISTORY" })).history.length === 1, "the plan to end", 10000);
  const [entry] = (await worker.call({ type: "GET_HISTORY" })).history;
  const [pair] = entry.pairs;

  assert.equal(pair.accepted, 1);
  assert.equal(pair.generated, 1);
  assert.equal(pair.saved, 1);
  assert.equal(pair.failed, 2);
  assert.deepEqual(
    pair.reasons.map((x) => [x.kind, x.title, x.reason]),
    [
      ["failed", "Full-Stack Software Engineer – Remote", "no company on the posting, so it cannot be saved"],
      ["failed", "Senior Software Engineer", "no company on the posting, so it cannot be saved"]
    ]
  );

  assert.equal(net.openaiCalls, 1, "only the job with a company is written");
  // The duplicate check is asked again just before the save, so get-item
  // comes twice for the one job.
  const posted = net.requests.filter((q) => /\/(get-item|save-data)$/.test(q.url));
  assert.deepEqual(
    [...new Set(posted.map((q) => q.body.company))],
    ["Cloud Hero"],
    "the collector is never asked about a job with no company"
  );
  assert.equal(posted.filter((q) => q.url.endsWith("/save-data")).length, 1);
  assert.deepEqual(state.local.jobs.map((j) => j.company), ["Cloud Hero"]);
});

done();
