// The Automation tab in the real panel (task 2.2): create, edit and delete a
// plan; refusals show, each naming its step; the next start matches the
// schedule, on the tab and on the Generate pane.
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { test, done } from "./harness.mjs";
import { openPanel, PAGE_HELPERS } from "./panel.mjs";

const panel = await openPanel();
const shots = process.env.BIDBOT_SHOTS || os.tmpdir();

try {
  await panel.run(new Function(`return (async () => { ${PAGE_HELPERS} })()`));

  await test("2.2 the panel loads and the Automation tab opens, hiding the profile's Save", async () => {
    const r = await panel.run(async () => {
      const { $, until, send, text } = window.h;
      await until(() => /Idle|from the last run/.test(text($("status"))));
      // Two saved profiles, one per region.
      await send({ type: "SAVE_PROFILE_AS", name: "EU full stack", profile: { region: "EU", countryName: "Romania", applicant: "ana" } });
      await send({ type: "SAVE_PROFILE_AS", name: "US · Data", profile: { region: "US", countryName: "USA", applicant: "sam" } });
      $("openSettings").click();
      $("subtab-automation").click();
      await until(() => /No plan is scheduled|Next start/.test(text($("automationStatus"))));
      return {
        paneShown: !$("subpane-automation").hidden,
        saveHidden: $("profileActions").hidden,
        status: text($("automationStatus")),
        empty: !$("planListEmpty").hidden
      };
    });
    assert.equal(r.paneShown, true);
    assert.equal(r.saveHidden, true);
    assert.equal(r.empty, true);
    assert.equal(r.status, "No plan is scheduled.");
  });

  await test("2.2 a plan that cannot be saved lists every reason, naming its step", async () => {
    const r = await panel.run(async () => {
      const { $, until, pick, type, text } = window.h;
      $("newPlan").click();
      // No name; step 2 on Dice routes by title with no US routing set.
      type($("planTimes"), "08:30, 13:30");
      const step1 = $("planSteps").children[0];
      pick(step1.querySelector("select"), "ejobs");
      type(step1.querySelector("textarea"), "software engineer\nbackend engineer");
      pick(step1.querySelectorAll("select")[1], "EU full stack");
      $("addStep").click();
      const step2 = $("planSteps").children[1];
      pick(step2.querySelector("select"), "dice");
      type(step2.querySelector("textarea"), "data engineer");
      pick(step2.querySelectorAll("select")[1], "__route__");
      $("savePlan").click();
      await until(() => !$("planErrors").hidden);
      return [...$("planErrors").children].map(text);
    });
    assert.ok(r.includes("the plan needs a name"), r.join(" | "));
    assert.ok(r.some((t) => t.startsWith("Step 2 (Dice): route by title needs a fallback profile for US jobs")), r.join(" | "));
  });

  await test("2.2 fixed, it saves and is listed with its schedule and steps", async () => {
    const r = await panel.run(async () => {
      const { $, until, pick, type, text } = window.h;
      type($("planName"), "Morning plan");
      pick($("planSteps").children[1].querySelectorAll("select")[1], "US · Data");
      $("savePlan").click();
      await until(() => $("planList").children.length === 1);
      const item = $("planList").children[0];
      return {
        editorHidden: $("planEditor").hidden,
        name: text(item.querySelector(".plan-name")),
        badge: text(item.querySelector(".plan-badge")),
        summaries: [...item.querySelectorAll(".plan-summary")].map(text),
        status: text($("planStatus"))
      };
    });
    assert.equal(r.editorHidden, true);
    assert.equal(r.name, "Morning plan");
    assert.equal(r.badge, "On");
    assert.deepEqual(r.summaries, ["Mon–Fri · 08:30, 13:30", "eJobs ×2 → Dice"]);
    assert.equal(r.status, "✓ Saved “Morning plan”.".replace("✓ ", ""));
  });

  await test("2.2 the next start shown matches the schedule, here and on Generate", async () => {
    const r = await panel.run(async () => {
      const { $, until, text } = window.h;
      await until(() => /Next start/.test(text($("automationStatus"))));
      // The next weekday 08:30 or 13:30 after now, computed independently.
      const now = new Date();
      let expected = null;
      for (let d = 0; d < 8 && !expected; d++) {
        const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d);
        if (day.getDay() === 0 || day.getDay() === 6) continue;
        for (const [h, m] of [[8, 30], [13, 30]]) {
          const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
          if (t > now) { expected = t; break; }
        }
      }
      const hhmm = expected.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
      return { status: text($("automationStatus")), nextRun: text($("nextRun")), hhmm, nextRunShown: !$("nextRun").hidden };
    });
    assert.match(r.status, new RegExp(`^Next start: .*${r.hhmm} · Morning plan`));
    assert.equal(r.nextRunShown, true);
    assert.match(r.nextRun, new RegExp(`^Next scheduled run: .*${r.hhmm} · Morning plan`));
  });

  await test("2.2 editing changes the plan in place", async () => {
    const r = await panel.run(async () => {
      const { $, until, type, text } = window.h;
      [...$("planList").children[0].querySelectorAll("button")].find((b) => b.textContent === "Edit").click();
      await until(() => !$("planEditor").hidden);
      const before = { name: $("planName").value, steps: $("planSteps").children.length };
      type($("planName"), "Morning plan v2");
      [...$("planSteps").children[1].querySelectorAll("button")].find((b) => b.textContent === "Remove").click();
      $("savePlan").click();
      await until(() => text($("planList").children[0]?.querySelector(".plan-name")) === "Morning plan v2");
      const item = $("planList").children[0];
      return { before, count: $("planList").children.length, steps: text(item.querySelectorAll(".plan-summary")[1]) };
    });
    assert.deepEqual(r.before, { name: "Morning plan", steps: 2 });
    assert.equal(r.count, 1, "edited, not added");
    assert.equal(r.steps, "eJobs ×2");
  });

  await test("2.2 pause hides the next start; deleting takes two clicks and empties the list", async () => {
    const r = await panel.run(async () => {
      const { $, until, text } = window.h;
      $("automationPaused").click();
      await until(() => /Paused/.test(text($("automationStatus"))));
      const paused = { status: text($("automationStatus")), nextRunHidden: $("nextRun").hidden };
      $("automationPaused").click();
      await until(() => /Next start/.test(text($("automationStatus"))));

      const del = [...$("planList").children[0].querySelectorAll("button")].find((b) => b.textContent === "Delete");
      del.click();
      const afterOne = $("planList").children.length;
      del.click();
      await until(() => $("planList").children.length === 0);
      return { paused, afterOne, empty: !$("planListEmpty").hidden, status: text($("automationStatus")) };
    });
    assert.equal(r.paused.status, "Paused — no plan starts on its own.");
    assert.equal(r.paused.nextRunHidden, true);
    assert.equal(r.afterOne, 1, "one click does not delete");
    assert.equal(r.empty, true);
    assert.equal(r.status, "No plan is scheduled.");
  });

  await test("4.3 the daily resume cap shows 150, saves an edit, and today's use is listed", async () => {
    const r = await panel.run(async () => {
      const { $, until, text, send } = window.h;
      const shown = { cap: $("resumeCap").value, today: text($("usageToday")) };
      $("resumeCap").value = "40";
      $("resumeCap").dispatchEvent(new Event("change"));
      await until(async () => (await send({ type: "GET_AUTOMATION" })).resumeCap === 40);
      await send({ type: "SET_AUTOMATION", patch: { resumeCap: 150 } });
      return shown;
    });
    assert.equal(r.cap, "150");
    assert.equal(r.today, "Today: no resumes written yet.");
  });

  await panel.shot(path.join(shots, "bidbot-automation.png"));
  await test("2.2 no errors in the page", async () => {
    assert.deepEqual(panel.problems, []);
  });
} finally {
  await panel.close();
}
done();
