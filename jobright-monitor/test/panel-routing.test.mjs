// Routing in the real panel (task 3.3), and the job row naming its profile
// (task 3.2).
import assert from "node:assert/strict";
import { test, done } from "./harness.mjs";
import { openPanel, PAGE_HELPERS } from "./panel.mjs";

const panel = await openPanel();
try {
  await panel.run(new Function(`return (async () => { ${PAGE_HELPERS} })()`));

  await test("3.3 a profile saved from a template remembers it, and the EU defaults appear", async () => {
    const r = await panel.run(async () => {
      const { $, until, pick, type, send, text } = window.h;
      await until(() => /Idle/.test(text($("status"))));
      $("openSettings").click();
      $("subtab-profile").click();
      // The real Load → Save as path, for the data template.
      await until(() => [...$("savedProfiles").options].some((o) => o.value === "template:EU · Data engineer"));
      pick($("savedProfiles"), "template:EU · Data engineer");
      $("loadSavedProfile").click();
      await until(() => /Loaded/.test(text($("savedProfilesStatus"))));
      type($("profileName"), "Ana EU data");
      $("saveProfileAs").click();
      await until(() => /Saved as "Ana EU data"/.test(text($("savedProfilesStatus"))));
      // The full stack one by message, to save time.
      await send({ type: "SAVE_PROFILE_AS", name: "Ana EU full stack", profile: { region: "EU", template: "EU · Full stack", applicant: "ana" } });
      await send({ type: "SAVE_PROFILE_AS", name: "Sam US", profile: { region: "US", applicant: "sam" } });

      $("subtab-automation").click();
      await until(() => $("routingRules").children.length === 1);
      const rule = $("routingRules").children[0];
      return {
        defaultsNote: !$("routingDefaults").hidden,
        words: rule.querySelector("input").value,
        profile: rule.querySelector("select").value,
        fallback: $("routingFallback").value,
        // Only EU profiles are offered for an EU rule.
        offered: [...rule.querySelector("select").options].map((o) => o.value)
      };
    });
    assert.equal(r.defaultsNote, true);
    assert.equal(r.words, "data engineer, big data, etl, data platform, analytics engineer");
    assert.equal(r.profile, "Ana EU data");
    assert.equal(r.fallback, "Ana EU full stack");
    assert.deepEqual(r.offered, ["", "Ana EU data", "Ana EU full stack"]);
  });

  await test("3.3 rules can be added, reordered and removed, then saved", async () => {
    const r = await panel.run(async () => {
      const { $, until, pick, type, send, text } = window.h;
      $("addRule").click();
      const second = $("routingRules").children[1];
      type(second.querySelector("input"), "frontend, react");
      pick(second.querySelector("select"), "Ana EU full stack");
      // Move it above the data rule.
      [...second.querySelectorAll("button")].find((b) => b.textContent === "Move up").click();
      const order = [...$("routingRules").children].map((li) => li.querySelector("input").value);
      $("addRule").click();
      const third = $("routingRules").children[2];
      [...third.querySelectorAll("button")].find((b) => b.textContent === "Remove").click();
      const count = $("routingRules").children.length;
      $("saveRouting").click();
      await until(() => /Saved European routing/.test(text($("routingStatus"))));
      const stored = (await send({ type: "GET_AUTOMATION" })).routing.EU;
      return { order, count, stored, defaultsNote: !$("routingDefaults").hidden };
    });
    assert.deepEqual(r.order, ["frontend, react", "data engineer, big data, etl, data platform, analytics engineer"]);
    assert.equal(r.count, 2, "the blank rule was removed");
    assert.deepEqual(r.stored.rules.map((x) => x.profile), ["Ana EU full stack", "Ana EU data"]);
    assert.deepEqual(r.stored.rules[0].words, ["frontend", "react"]);
    assert.equal(r.stored.fallback, "Ana EU full stack");
    assert.equal(r.defaultsNote, false, "saved routing is no longer the defaults");
  });

  await test("3.3 a cross-region rule is refused and the reason shown", async () => {
    const r = await panel.run(async () => {
      const { $, until, pick, text } = window.h;
      // US routing, pointed at nothing US by forcing an EU name into the copy.
      pick($("routingRegion"), "US");
      $("addRule").click();
      const rule = $("routingRules").children[0];
      const select = rule.querySelector("select");
      select.append(new Option("Ana EU data", "Ana EU data"));
      pick(select, "Ana EU data");
      rule.querySelector("input").value = "data";
      rule.querySelector("input").dispatchEvent(new Event("input", { bubbles: true }));
      $("saveRouting").click();
      await until(() => !$("routingErrors").hidden);
      return [...$("routingErrors").children].map(text);
    });
    assert.ok(r.some((t) => /sends US jobs to "Ana EU data", a European profile/.test(t)), r.join(" | "));
  });

  await test("3.2 a job's row names the profile it was written with and how it was chosen", async () => {
    const r = await panel.run(async () => {
      const { $, until, text } = window.h;
      $("closeSettings").click();
      const base = { source: "bestjobs", region: "EU", index: 1, company: "Data Co", location: "Remote", workplace: [] };
      await chrome.runtime.sendMessage({ type: "JOB_ADDED", job: { ...base, key: "k1", href: "https://x/1", title: "Big Data Engineer", profileName: "Ana EU data", routeRule: 1 } });
      await chrome.runtime.sendMessage({ type: "JOB_ADDED", job: { ...base, key: "k2", href: "https://x/2", title: "Go Developer", index: 2, profileName: "Ana EU full stack", routeRule: null } });
      await chrome.runtime.sendMessage({ type: "JOB_ADDED", job: { ...base, key: "k3", href: "https://x/3", title: "Plain Step", index: 3, profileName: "Ana EU full stack" } });
      await until(() => $("list").children.length >= 3);
      return [...$("list").querySelectorAll(".job-meta")].map(text);
    });
    assert.deepEqual(r.slice(-3), [
      "#1 · Ana EU data (routing rule 1)",
      "#2 · Ana EU full stack (routing fallback)",
      "#3 · Ana EU full stack"
    ]);
  });

  await test("3.x no errors in the page", async () => {
    assert.deepEqual(panel.problems, []);
  });
} finally {
  await panel.close();
}
done();
