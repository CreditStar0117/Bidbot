// The Applying tab in the real panel (task 7.1): the seed questions are asked
// once and land in the details and stored answers; details and preferences
// save with the profile; Save refuses what cannot be read.
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { test, done } from "./harness.mjs";
import { openPanel, PAGE_HELPERS } from "./panel.mjs";

const panel = await openPanel();
const shots = process.env.BIDBOT_SHOTS || os.tmpdir();

try {
  await panel.run(new Function(`return (async () => { ${PAGE_HELPERS} })()`));

  await test("7.1 the seed questions show once, and their answers fill the details", async () => {
    const r = await panel.run(async () => {
      const { $, until, pick, type, text } = window.h;
      await until(() => /Idle|from the last run/.test(text($("status"))));
      $("openSettings").click();
      $("subtab-applying").click();
      await until(() => !$("seedCard").hidden);
      const shown = !$("seedCard").hidden;
      type($("seedHeard"), "Job board");
      pick($("seedRelocation"), "no");
      pick($("seedWorkMode"), "remote");
      type($("seedStart"), "Two weeks after an offer");
      $("seedSave").click();
      await until(() => $("seedCard").hidden);
      return {
        shown,
        relocation: $("apRelocation").value,
        workMode: $("apWorkMode").value,
        start: $("apEarliestStart").value,
        answers: $("storedAnswers").value,
        seeded: window.__storage.profile.applySeeded,
        dirty: !$("saveProfile").disabled,
        gender: $("apGender").value,
        generated: $("generatedAnswers").checked,
        attestation: $("attestation").checked
      };
    });
    assert.equal(r.shown, true);
    assert.equal(r.relocation, "no");
    assert.equal(r.workMode, "remote");
    assert.equal(r.start, "Two weeks after an offer");
    assert.equal(r.answers, "Q: How did you hear about this job?\nA: Job board");
    assert.equal(r.seeded, true);
    assert.equal(r.dirty, false, "the seed answers are already saved");
    assert.equal(r.gender, "Prefer not to say");
    assert.equal(r.generated, true);
    assert.equal(r.attestation, false);
  });

  await test("7.1 details and preferences save with the profile; Save refuses what cannot be read", async () => {
    const r = await panel.run(async () => {
      const { $, until, type, text } = window.h;
      type($("apFirstName"), "Ana");
      type($("apLastName"), "Pop");
      type($("apEmail"), "ana@example.com");
      type($("apWorkAuth"), "EU: perhaps");
      $("attestation").click();
      $("saveProfile").click();
      await until(() => /Could not save/.test(text($("profileStatus"))));
      const refused = text($("profileStatus"));
      type($("apWorkAuth"), "EU: yes\nUS: no");
      $("saveProfile").click();
      await until(() => text($("profileStatus")) === "Saved.");
      const p = window.__storage.profile;
      return { refused, first: p.apFirstName, auth: p.apWorkAuth, attestation: p.attestation, seeded: p.applySeeded, card: $("seedCard").hidden };
    });
    assert.match(r.refused, /^Could not save: applicant details: work authorisation for EU is "perhaps", expected yes or no/);
    assert.equal(r.first, "Ana");
    assert.equal(r.auth, "EU: yes\nUS: no");
    assert.equal(r.attestation, true);
    assert.equal(r.seeded, true, "a later Save keeps the seed settled");
    assert.equal(r.card, true);
    await panel.shot(path.join(shots, "bidbot-applying.png"));
  });

  await test("7.1 the Automation tab hides Save; the Applying tab shows it", async () => {
    const r = await panel.run(async () => {
      const { $ } = window.h;
      $("subtab-automation").click();
      const onAutomation = $("profileActions").hidden;
      $("subtab-applying").click();
      return { onAutomation, onApplying: $("profileActions").hidden };
    });
    assert.deepEqual(r, { onAutomation: true, onApplying: false });
  });

  for (const p of panel.problems) console.log(`     page: ${p}`);
} finally {
  await panel.close();
}

done();
