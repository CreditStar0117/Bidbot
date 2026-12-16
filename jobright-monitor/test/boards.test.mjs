// The EU board adapters on pages saved from their sites
// (test/fixtures/boards/). Each adapter is loaded exactly as the manifest
// loads it — workplace.js, then the kit, then the board's own file — in a
// real browser, and asked to stream. What it sends back is what the worker
// would see.
//
// The pages the adapters fetch are served by the stand-in `fetch` below
// rather than over the network: a board's own markup, saved once, read the
// way the adapter reads it live. It answers by path, since the test server's
// origin stands in for the board's — what is being checked is which pages an
// adapter asks for, and what it makes of them.
import assert from "node:assert/strict";
import { startBrowser } from "./browser.mjs";
import { test, done, until } from "./harness.mjs";

const browser = await startBrowser({ port: 9336 });

// What each board path answers with, as the adapter asks for it. Every path
// the adapter asks for is recorded, served or not.
async function serve(page, routes) {
  await page.eval(`
    window.__fetched = [];
    window.__fetchedFull = [];
    const routes = ${JSON.stringify(routes)};
    window.fetch = async (url) => {
      const full = new URL(String(url), location.href);
      window.__fetchedFull.push(full.pathname + full.search);
      const path = full.pathname;
      window.__fetched.push(path);
      const file = routes[path];
      if (!file) return new Response("", { status: 404 });
      const res = await window.__realFetch(file);
      return new Response(await res.text(), { status: 200, headers: { "content-type": "text/html" } });
    };
    true
  `);
}

// Streams one board and returns the jobs it found, in order.
async function harvest(page, { scripts, options, routes }) {
  await page.eval("window.__realFetch = window.__realFetch || window.fetch.bind(window); true");
  await page.inject(...scripts);
  await serve(page, routes);
  const started = await page.deliver({ type: "START_STREAM", options });
  assert.equal(started?.ok, true, "the adapter should start");
  await until(
    async () => (await page.sent()).some((m) => m.type === "FEED_STATUS" && m.status?.harvestComplete),
    "the harvest to finish",
    15000
  );
  return (await page.sent()).filter((m) => m.type === "JOB_FOUND").map((m) => m.job);
}

const WR = {
  "/remote-jobs/romania": "/test/fixtures/boards/workremotely-romania.html",
  "/remote-jobs/romania/data": "/test/fixtures/boards/workremotely-romania-data.html"
};
const WR_SCRIPTS = ["workplace.js", "pagecheck.js", "content-eu-kit.js", "content-workremotely.js"];

await test("Work Remotely: the country's list is read, card by card", async () => {
  const page = await browser.newPage("/test/fixtures/boards/workremotely-romania.html");
  const jobs = await harvest(page, {
    scripts: WR_SCRIPTS,
    options: { searchTitle: "AI Engineer", country: "Romania", autoScroll: false },
    routes: WR
  });

  // Only the titles this search really is — the board's list is every field.
  assert.deepEqual(
    jobs.map((j) => j.title),
    ["AI Engineer (Technical Product Owner)", "Applied AI Engineer"]
  );
  const [first] = jobs;
  assert.equal(first.company, "Foxelli Group");
  assert.equal(first.location, "Romania +15");
  assert.ok(
    first.href.endsWith("/jobs/ai-engineer-technical-product-owner-at-foxelli-group-96df9c582f"),
    first.href
  );
  assert.equal(first.source, "workremotely");
  assert.equal(first.region, "EU");
});

await test("Work Remotely: a search follows the facet the board itself lists", async () => {
  const page = await browser.newPage("/test/fixtures/boards/workremotely-romania.html");
  const jobs = await harvest(page, {
    scripts: WR_SCRIPTS,
    options: { searchTitle: "Data Engineer", country: "Romania", autoScroll: true },
    routes: WR
  });
  const asked = await page.eval("window.__fetched");
  assert.ok(
    asked.includes("/remote-jobs/romania/data"),
    `"data" should have been followed, asked: ${JSON.stringify(asked)}`
  );
  // "engineer" reaches "engineering" too, and nothing reaches "marketing".
  assert.ok(asked.includes("/remote-jobs/romania/engineering"), JSON.stringify(asked));
  assert.ok(!asked.some((u) => u.endsWith("/marketing")));
  assert.ok(jobs.length > 0, "the facet page should have added jobs");
});

await test("Work Remotely: no country set reads the newest of everywhere", async () => {
  const page = await browser.newPage("/test/fixtures/boards/workremotely-romania.html");
  await harvest(page, {
    scripts: WR_SCRIPTS,
    options: { searchTitle: "AI Engineer", country: "", autoScroll: true },
    routes: { "/": "/test/fixtures/boards/workremotely-romania.html" }
  });
  const asked = await page.eval("window.__fetched");
  assert.deepEqual(asked, ["/"], "the country lists are not touched without a country");
});

// ---- EU Remote Jobs ----------------------------------------------------------

const EU = {
  "/jobs/": "/test/fixtures/boards/euremotejobs-search.html",
  "/job-region/romania/": "/test/fixtures/boards/euremotejobs-region.html"
};
const EU_SCRIPTS = ["workplace.js", "pagecheck.js", "content-eu-kit.js", "content-euremotejobs.js"];

await test("EU Remote Jobs: the search is asked first, cut to the country", async () => {
  const page = await browser.newPage("/test/fixtures/boards/euremotejobs-search.html");
  const jobs = await harvest(page, {
    scripts: EU_SCRIPTS,
    options: { searchTitle: "Data Engineer", country: "Romania", autoScroll: false },
    routes: EU
  });
  const asked = await page.eval("window.__fetched");
  assert.deepEqual(asked, ["/jobs/"], "only the search, with autoScroll off");

  assert.deepEqual(
    jobs.map((j) => j.title),
    ["Data Engineer, AI & Analytics (Remote – Contractor)", "Data Engineer/Revenue Intelligence", "Data Engineer III"]
  );
  const [first] = jobs;
  assert.ok(first.company, `a company was read: ${first.company}`);
  assert.ok(first.href.includes("/job/"), first.href);
  assert.equal(first.source, "euremotejobs");
});

await test("EU Remote Jobs: the search's query and region are the profile's", async () => {
  const page = await browser.newPage("/test/fixtures/boards/euremotejobs-search.html");
  await harvest(page, {
    scripts: EU_SCRIPTS,
    options: { searchTitle: "Data Engineer", country: "Romania", autoScroll: false },
    routes: {}
  });
  const full = await page.eval("window.__fetchedFull");
  assert.ok(full[0].includes("search_keywords=Data+Engineer"), full[0]);
  assert.ok(full[0].includes("search_region=romania"), full[0]);
});

await test("EU Remote Jobs: the region's pages follow the search", async () => {
  const page = await browser.newPage("/test/fixtures/boards/euremotejobs-search.html");
  const jobs = await harvest(page, {
    scripts: EU_SCRIPTS,
    options: { searchTitle: "Engineer", country: "Romania", autoScroll: true },
    routes: EU
  });
  const asked = await page.eval("window.__fetched");
  assert.deepEqual(asked.slice(0, 2), ["/jobs/", "/job-region/romania/"]);
  // The region page's own next link is followed, and its 404 ends the walk.
  assert.ok(asked.includes("/job-region/romania/page/2/"), JSON.stringify(asked));
  // A card from the region list, which the search did not carry.
  assert.ok(jobs.some((j) => j.title === "Lead AI Engineer"), jobs.map((j) => j.title).join(", "));
  const lead = jobs.find((j) => j.title === "Lead AI Engineer");
  assert.ok(lead.location.includes("Romania"), lead.location);
});

await test("EU Remote Jobs: no country searches every region and walks none", async () => {
  const page = await browser.newPage("/test/fixtures/boards/euremotejobs-search.html");
  await harvest(page, {
    scripts: EU_SCRIPTS,
    options: { searchTitle: "Data Engineer", country: "", autoScroll: true },
    routes: EU
  });
  const full = await page.eval("window.__fetchedFull");
  assert.equal(full.length, 1, JSON.stringify(full));
  assert.ok(!full[0].includes("search_region"), full[0]);
});

await browser.close();
done();
