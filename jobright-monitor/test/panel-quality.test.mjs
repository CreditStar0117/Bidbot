// Quality rules in the real panel (tasks 5.1, 5.3): loading "EU · Full stack"
// fills the rules; Save refuses rules it cannot read; a job row shows the
// gate's warnings, a regeneration, or a hold.
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { test, done } from "./harness.mjs";
import { openPanel, PAGE_HELPERS } from "./panel.mjs";

const panel = await openPanel();
const shots = process.env.BIDBOT_SHOTS || os.tmpdir();

try {
  await panel.run(new Function(`return (async () => { ${PAGE_HELPERS} })()`));

  await test("5.1 loading “EU · Full stack” fills the quality rules", async () => {
    const r = await panel.run(async () => {
      const { $, until, pick, text } = window.h;
      await until(() => /Idle|from the last run/.test(text($("status"))));
      $("openSettings").click();
      $("subtab-profile").click();
      pick($("savedProfiles"), "template:EU · Full stack");
      $("loadSavedProfile").click();
      await until(() => $("qualityBullets").value);
      $("subtab-chatgpt")?.click();
      return {
        roles: $("qualityRoles").value.split("\n"),
        bullets: $("qualityBullets").value,
        skills: $("qualitySkillLines").value,
        words: $("qualityMinWords").value,
        banned: $("qualityBanned").value,
        headline: $("qualityHeadline").value,
        dirty: !$("saveProfile").disabled
      };
    });
    assert.equal(r.roles.length, 5);
    assert.equal(r.roles[0], "Senior Software Engineer | eSolutions.tech | Bucharest, Romania | Mar 2020 - Present");
    assert.equal(r.bullets, "7/5/5/5/2");
    assert.equal(r.skills, "6");
    assert.equal(r.words, "25");
    for (const w of ["Led", "Architected", "Collaborated"]) assert.ok(r.banned.split(/,\s*/).includes(w), w);
    assert.equal(r.headline, "Senior Software Engineer");
    assert.equal(r.dirty, true, "loaded, waiting for Save");
  });

  await test("5.1 Save refuses rules it cannot read and says why; good rules save", async () => {
    const r = await panel.run(async () => {
      const { $, until, type, text } = window.h;
      type($("qualityBullets"), "7/x");
      $("saveProfile").click();
      await until(() => /Could not save/.test(text($("profileStatus"))));
      const refused = text($("profileStatus"));
      type($("qualityBullets"), "7/5/5/5/2");
      $("saveProfile").click();
      await until(() => text($("profileStatus")) === "Saved.");
      return { refused, stored: window.__storage.profile.qualityBullets, roles: window.__storage.profile.qualityRoles.split("\n").length };
    });
    assert.match(r.refused, /^Could not save: quality rules: bullets per role must be numbers separated by \//);
    assert.equal(r.stored, "7/5/5/5/2");
    assert.equal(r.roles, 5);
  });

  await test("5.3 a job row warns about broken rules, says when it was written twice, and shows a hold", async () => {
    const r = await panel.run(async () => {
      const { $, until, text, send } = window.h;
      $("closeSettings")?.click();
      const job = (n) => ({ key: `https://ejobs.example/posting/${n}`, href: `https://ejobs.example/posting/${n}`, title: `Engineer ${n}`, company: `Co ${n}`, source: "ejobs" });
      const base = { ok: true, descriptionFound: true, descriptionText: "x", descriptionHtml: "<p>x</p>" };
      const resume = (extra) => ({ ok: true, html: "<html></html>", raw: "const resume = {};", warnings: [], gate: [], ...extra });
      const rows = [
        [1, resume({ gate: ["5 skill lines, expected 6"] }), { ok: true }],
        [2, resume({ regenerated: ['eSolutions.tech bullet 1 uses "Led"'] }), { ok: true }],
        [3, resume({ regenerated: ["Deloitte: 4 bullets, expected 5"], hold: ["Deloitte: 4 bullets, expected 5"] }), { ok: true }]
      ];
      for (const [n, res, save] of rows) {
        await send({ type: "JOB_ADDED", job: job(n) });
        await send({ type: "JOB_DETAIL", key: job(n).key, detail: { ...base, resume: res, save } });
      }
      const rowFor = (n) => [...document.querySelectorAll("li")].find((li) => li.textContent.includes(`Engineer ${n}`));
      await until(() => rowFor(3)?.textContent.includes("Held"));
      const notes = (n) => [...rowFor(n).querySelectorAll(".job-note")].map(text);
      return { one: notes(1), two: notes(2), three: notes(3) };
    });
    assert.ok(r.one.includes("Quality: 5 skill lines, expected 6"), r.one.join(" | "));
    assert.ok(r.one.includes("Saved with resume"), r.one.join(" | "));
    assert.ok(r.two.includes('Written twice — the first answer broke: eSolutions.tech bullet 1 uses "Led"'), r.two.join(" | "));
    assert.ok(r.three.includes("Held for review: Deloitte: 4 bullets, expected 5"), r.three.join(" | "));
    assert.ok(r.three.includes("Saved, held for your review — it stays pending until approved"), r.three.join(" | "));
  });

  await test("lengthen: a job row says how many short bullets were lengthened, and why any was kept or none was", async () => {
    const r = await panel.run(async () => {
      const { until, text, send } = window.h;
      const job = (n) => ({ key: `https://ejobs.example/posting/${n}`, href: `https://ejobs.example/posting/${n}`, title: `Engineer ${n}`, company: `Co ${n}`, source: "ejobs" });
      const base = { ok: true, descriptionFound: true, descriptionText: "x", descriptionHtml: "<p>x</p>" };
      const resume = (extra) => ({ ok: true, html: "<html></html>", raw: "const resume = {};", warnings: [], gate: [], ...extra });
      const l = (name) => ({ id: "x", name, from: 21, to: 31 });
      const rows = [
        [4, resume({ lengthened: [l("Deloitte bullet 4"), l("Bigstep bullet 2")], notLengthened: [] })],
        [
          5,
          resume({
            lengthened: [l("Deloitte bullet 4")],
            notLengthened: [{ id: "y", name: "Bigstep bullet 2", why: 'the keyword "Ansible" was dropped' }],
            gate: ["Bigstep bullet 2: 22 words, at least 25"]
          })
        ],
        [
          6,
          resume({
            lengthened: [],
            notLengthened: [{ id: "z", name: "Info World bullet 1", why: "the figure 4 was dropped" }],
            gate: ["Info World bullet 1: 21 words, at least 25"]
          })
        ]
      ];
      for (const [n, res] of rows) {
        await send({ type: "JOB_ADDED", job: job(n) });
        await send({ type: "JOB_DETAIL", key: job(n).key, detail: { ...base, resume: res, save: { ok: true } } });
      }
      const rowFor = (n) => [...document.querySelectorAll("li")].find((li) => li.textContent.includes(`Engineer ${n}`));
      await until(() => rowFor(6)?.textContent.includes("Not lengthened"));
      const notes = (n) => [...rowFor(n).querySelectorAll(".job-note")].map(text);
      return { four: notes(4), five: notes(5), six: notes(6) };
    });
    assert.ok(r.four.includes("Lengthened 2 short bullets"), r.four.join(" | "));
    assert.ok(!r.four.some((n) => n.startsWith("Quality:")), r.four.join(" | "));
    assert.ok(
      r.five.includes('Lengthened 1 short bullet · 1 kept as written: Bigstep bullet 2 (the keyword "Ansible" was dropped)'),
      r.five.join(" | ")
    );
    assert.ok(r.five.includes("Quality: Bigstep bullet 2: 22 words, at least 25"), r.five.join(" | "));
    assert.ok(r.six.includes("Not lengthened: Info World bullet 1 (the figure 4 was dropped)"), r.six.join(" | "));
  });

  await panel.shot(path.join(shots, "bidbot-quality.png"));
  await test("5.x no errors in the page", async () => {
    assert.deepEqual(panel.problems, []);
  });
} finally {
  await panel.close();
}
done();
