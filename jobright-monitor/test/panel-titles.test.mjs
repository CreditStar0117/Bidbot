// Several titles in the real panel: the search field takes them separated by
// commas, the status line says which search is on, and Start stays off
// between two searches until the run ends. The worker's side is in
// test/titles.test.mjs; here its answers are given by hand.
import assert from "node:assert/strict";
import { test, done } from "./harness.mjs";
import { openPanel, PAGE_HELPERS } from "./panel.mjs";

const panel = await openPanel();

try {
  await panel.run(new Function(`return (async () => { ${PAGE_HELPERS} })()`));

  await test("the search field asks for several titles", async () => {
    const r = await panel.run(async () => {
      const { $, pick } = window.h;
      pick($("jobSource"), "bestjobs");
      return { visible: !$("searchTitle").hidden, placeholder: $("searchTitle").placeholder };
    });
    assert.equal(r.visible, true);
    assert.match(r.placeholder, /Software Engineer, Full Stack Engineer, Java Engineer/);
  });

  await test("Start with several titles follows each search, and Start waits for the run to end", async () => {
    const r = await panel.run(async () => {
      const { $, until, type, text } = window.h;
      // The worker's Start is answered here; every other message still
      // reaches it.
      const sent = [];
      window.__bgListeners = window.__bgListeners.map((fn) => (msg, s, respond) => (msg?.type === "START" ? undefined : fn(msg, s, respond)));
      window.__bgListeners.unshift((msg, s, respond) => {
        if (msg?.type !== "START") return;
        sent.push(msg.options.searchTitle);
        respond({ ok: true, titles: ["Software Engineer", "Java Engineer"] });
      });
      const tell = (msg) => chrome.runtime.sendMessage(msg);
      const snap = () => ({ status: text($("status")), start: $("start").disabled, stop: $("stop").disabled });

      type($("searchTitle"), "Software Engineer, Java Engineer");
      $("start").click();
      await until(() => /search 1 of 2/.test(text($("status"))));
      const started = snap();

      tell({ type: "FEED_STATUS", status: { streaming: true, harvesting: true, accepted: 1, total: 3, limit: 50, onRecommendPage: true } });
      await until(() => /Scrolling/.test(text($("status"))));
      const scrolling = snap();

      // The first board's harvest is over; the queue is not yet.
      tell({ type: "FEED_STATUS", status: { streaming: false, accepted: 2, total: 5, limit: 50, onRecommendPage: true } });
      await until(() => /before the next title/.test(text($("status"))));
      const between = snap();

      tell({ type: "PLAN_PROGRESS", planName: "BestJobs · 2 titles", index: 1, pairs: 2, title: "Java Engineer" });
      await until(() => /Java Engineer — search 2 of 2/.test(text($("status"))));
      const second = snap();

      tell({ type: "RUN_ENDED", record: { kind: "plan", outcome: "done" } });
      await until(() => /every title searched/.test(text($("status"))));
      const ended = snap();
      return { sent, started, scrolling, between, second, ended };
    });

    assert.deepEqual(r.sent, ["Software Engineer, Java Engineer"], "the typed text goes to the worker as it is");
    assert.match(r.started.status, /^Software Engineer — search 1 of 2 · opening the board/);
    assert.equal(r.started.start, true);
    assert.equal(r.started.stop, false);
    assert.match(r.scrolling.status, /^Software Engineer — search 1 of 2 · Scrolling the list… 1 new of 50/);
    assert.match(r.between.status, /^Software Engineer — search 1 of 2 · 2 new of 5 seen · writing their resumes before the next title/);
    assert.equal(r.between.start, true, "Start stays off between two searches");
    assert.equal(r.between.stop, false, "and Stop stays on");
    assert.match(r.second.status, /^Java Engineer — search 2 of 2/);
    assert.match(r.ended.status, /^Done · every title searched/);
    assert.equal(r.ended.start, false, "Start is back once the run has ended");
  });

  await test("nothing went wrong in the page", () => {
    assert.deepEqual(panel.problems, []);
  });
} finally {
  await panel.close();
}

done();
