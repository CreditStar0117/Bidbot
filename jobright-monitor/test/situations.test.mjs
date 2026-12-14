// What kind of page this is (task 8.5): one fixture per situation of design
// decision 14, each reported with its reason — and nothing on any of them is
// clicked, typed into or waited out.
import assert from "node:assert/strict";
import { startBrowser } from "./browser.mjs";
import { test, done } from "./harness.mjs";

const browser = await startBrowser({ port: 9334 });

const CASES = [
  ["signin.html", "signin", /sign-in form/],
  ["account.html", "account", /account created/],
  ["challenge.html", "challenge", /reCAPTCHA checkbox/],
  ["code.html", "code", /verification code/],
  ["assessment.html", "assessment", /hackerrank\.com/],
  ["already.html", "already-applied", /You have already applied/],
  ["already-ro.html", "already-applied", /Ai aplicat deja/],
  ["closed.html", "closed", /no longer accepting applications/],
  ["closed-ro.html", "closed", /anunțul a expirat/i],
  ["closed-looking-for.html", "closed", /job you are looking for is no longer open/i],
  ["guest.html", null],
  ["invisible-check.html", null],
  ["german.html", null]
];

try {
  const page = await browser.newPage();
  for (const [file, kind, reason] of CASES) {
    await test(`8.5 ${file}: ${kind || "an ordinary page"}`, async () => {
      await page.goto(`/test/fixtures/apply/situations/${file}`);
      await page.injectIsolated(["pagecheck.js", "content-apply-kit.js"]);
      const r = await page.deliver({ type: "APPLY_SCAN" });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.situation?.kind ?? null, kind, JSON.stringify(r.situation));
      if (reason) assert.match(r.situation.reason, reason);
      assert.deepEqual(await page.clicks(), [], "nothing clicked");
      if (file === "german.html") assert.equal(r.lang, "de");
      if (file === "invisible-check.html") assert.equal(r.hasFile, true, "the form behind an invisible check is still the form");
    });
  }

  await test("8.5 a solved checkbox is not a stop", async () => {
    await page.goto("/test/fixtures/apply/situations/challenge.html");
    await page.run(() => {
      document.querySelector('[name="g-recaptcha-response"]').value = "token";
    });
    await page.injectIsolated(["pagecheck.js", "content-apply-kit.js"]);
    assert.equal((await page.deliver({ type: "APPLY_CHECK" })).situation, null);
  });

  await test("8.5 the inputs were left as they were", async () => {
    await page.goto("/test/fixtures/apply/situations/code.html");
    await page.injectIsolated(["pagecheck.js", "content-apply-kit.js"]);
    await page.deliver({ type: "APPLY_SCAN" });
    assert.equal(await page.run(() => document.getElementById("c").value), "");
    for (const p of page.problems.filter((p) => !/404/.test(p))) console.log(`     page: ${p}`);
  });
} finally {
  await browser.close();
}

done();
