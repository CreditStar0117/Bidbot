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
      // A route may name the query too, for a board whose pages share a path.
      const file = routes[path + full.search] || routes[path];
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

// ---- Working Nomads ----------------------------------------------------------
//
// Its list is not in any page: the board renders it from its own search
// index. test/fixtures/boards/workingnomads-search.json is a real reply to
// the query the adapter builds — trimmed to the fields it reads, with one
// closed job added so the expired rule has something to drop.

const WN_SCRIPTS = ["workplace.js", "pagecheck.js", "content-eu-kit.js", "content-workingnomads.js"];

// The search is a POST, so the stand-in records the body as well.
async function serveSearch(page, file) {
  await page.eval(`
    window.__realFetch = window.__realFetch || window.fetch.bind(window);
    window.__posts = [];
    window.__fetched = [];
    window.__fetchedFull = [];
    window.fetch = async (url, init) => {
      const full = new URL(String(url), location.href);
      window.__fetched.push(full.pathname);
      window.__fetchedFull.push(full.pathname + full.search);
      if (full.pathname === "/jobsapi/_search") {
        window.__posts.push(JSON.parse(init.body));
        // One page of results only: the second ask comes back empty, which
        // is how the adapter learns the walk is over.
        if (window.__posts.length > 1) {
          return new Response(JSON.stringify({ hits: { hits: [] } }), { status: 200 });
        }
        const res = await window.__realFetch(${JSON.stringify(file)});
        return new Response(await res.text(), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("", { status: 404 });
    };
    true
  `);
}

await test("Working Nomads: the index is asked, and a closed job is left out", async () => {
  const page = await browser.newPage("/test/fixtures/boards/workremotely-romania.html");
  await page.inject(...WN_SCRIPTS);
  await serveSearch(page, "/test/fixtures/boards/workingnomads-search.json");
  const started = await page.deliver({
    type: "START_STREAM",
    options: { searchTitle: "Engineer", country: "Romania", autoScroll: false }
  });
  assert.equal(started?.ok, true);
  await until(
    async () => (await page.sent()).some((m) => m.type === "FEED_STATUS" && m.status?.harvestComplete),
    "the harvest to finish",
    15000
  );
  const jobs = (await page.sent()).filter((m) => m.type === "JOB_FOUND").map((m) => m.job);

  assert.deepEqual(
    jobs.map((j) => j.title),
    [
      "Staff Platform Engineer - Agentic Engineering",
      "Implementation Engineer",
      "Senior Software Engineer - Search Engineering - Elasticsearch"
    ],
    "the closed job should not be streamed"
  );
  const [, implementation] = jobs;
  assert.equal(implementation.company, "Neara");
  assert.equal(implementation.location, "Romania");
  assert.ok(implementation.href.endsWith("/jobs/implementation-engineer-neara-2076845"), implementation.href);
  assert.equal(implementation.source, "workingnomads");
  // Every country a job may be held from reaches the country rule.
  assert.ok(jobs[0].location.includes("Romania"), jobs[0].location);
  assert.ok(jobs[0].location.includes("Germany"), jobs[0].location);
});

await test("Working Nomads: the query asks for the title and only places this country can hold", async () => {
  const page = await browser.newPage("/test/fixtures/boards/workremotely-romania.html");
  await page.inject(...WN_SCRIPTS);
  await serveSearch(page, "/test/fixtures/boards/workingnomads-search.json");
  await page.deliver({
    type: "START_STREAM",
    options: { searchTitle: "Data Engineer", country: "Romania", autoScroll: false }
  });
  await until(async () => (await page.eval("window.__posts.length")) > 0, "the search", 15000);
  const [body] = await page.eval("window.__posts");

  assert.deepEqual(body.query.bool.must, [{ match: { title: "Data Engineer" } }]);
  assert.deepEqual(body.query.bool.must_not, [{ term: { expired: true } }]);
  const places = body.query.bool.filter[0].bool.should.map((c) => c.match_phrase.locations);
  assert.equal(places[0], "Romania", JSON.stringify(places));
  assert.ok(places.includes("Europe") && places.includes("Anywhere"), JSON.stringify(places));
  assert.equal(body.query.bool.filter[0].bool.minimum_should_match, 1);
});

await test("Working Nomads: no country asks the index for every place", async () => {
  const page = await browser.newPage("/test/fixtures/boards/workremotely-romania.html");
  await page.inject(...WN_SCRIPTS);
  await serveSearch(page, "/test/fixtures/boards/workingnomads-search.json");
  await page.deliver({
    type: "START_STREAM",
    options: { searchTitle: "Engineer", country: "", autoScroll: false }
  });
  await until(async () => (await page.eval("window.__posts.length")) > 0, "the search", 15000);
  const [body] = await page.eval("window.__posts");
  assert.equal(body.query.bool.filter, undefined, JSON.stringify(body.query.bool));
});

await test("Working Nomads: a US profile asks for the USA, its halves, North America and anywhere", async () => {
  const page = await browser.newPage("/test/fixtures/boards/workremotely-romania.html");
  await page.inject(...WN_SCRIPTS);
  await serveSearch(page, "/test/fixtures/boards/workingnomads-search.json");
  await page.deliver({
    type: "START_STREAM",
    options: { searchTitle: "Engineer", country: "", region: "US", autoScroll: false }
  });
  await until(async () => (await page.eval("window.__posts.length")) > 0, "the search", 15000);
  const [body] = await page.eval("window.__posts");
  const places = body.query.bool.filter[0].bool.should.map((c) => c.match_phrase.locations);
  assert.deepEqual(places, ["USA", "USA - East", "USA - West", "Anywhere", "Worldwide", "North America"]);
  // Every job it streams is filed under the profile's market.
  await until(
    async () => (await page.sent()).some((m) => m.type === "FEED_STATUS" && m.status?.harvestComplete),
    "the harvest to finish",
    15000
  );
  const jobs = (await page.sent()).filter((m) => m.type === "JOB_FOUND").map((m) => m.job);
  assert.ok(jobs.length > 0);
  assert.ok(jobs.every((j) => j.region === "US"), JSON.stringify(jobs.map((j) => j.region)));
});

// ---- BestJobs -----------------------------------------------------------------
//
// test/fixtures/boards/bestjobs-search.json is five items from real replies to
// the adapter's query for "Software Engineer" in Romania (December 2026),
// trimmed to the fields it reads. Two of them are micro1.ai reposts: an empty
// companyName and no employerId.

await test("BestJobs: a job with no employer is not streamed", async () => {
  const jobs = await harvest(await browser.newPage("/test/fixtures/boards/workremotely-romania.html"), {
    scripts: ["workplace.js", "pagecheck.js", "content-eu-kit.js", "content-bestjobs.js"],
    options: { searchTitle: "Software Engineer", autoScroll: false },
    routes: { "/api/proxy/v2/jobs": "/test/fixtures/boards/bestjobs-search.json" }
  });
  assert.deepEqual(
    jobs.map((j) => [j.title, j.company]),
    [
      ["Software Engineer Frontend - React", "Uvation"],
      [".NET Software Engineer", "Wizeline"],
      ["IT Software Engineer (Mainframe) Romania", "Nelnet"]
    ],
    "the two reposts with no company should be left out"
  );
  assert.match(jobs[0].href, /\/en\/job\/software-engineer-frontend-react$/);
  assert.equal(jobs[0].source, "bestjobs");
});

// ---- CodeMind Jobs -----------------------------------------------------------
//
// Its lists are served as plain HTML at the address the app shows them at,
// one per country: test/fixtures/boards/codemind-*.html are those pages, saved
// and trimmed. Every list is the path "/", so the stand-in answers by the
// `country` the adapter asks for.

const CM_SCRIPTS = ["workplace.js", "pagecheck.js", "content-eu-kit.js", "content-codemind.js"];

async function serveLists(page, byCountry) {
  await page.eval(`
    window.__realFetch = window.__realFetch || window.fetch.bind(window);
    window.__fetchedFull = [];
    const byCountry = ${JSON.stringify(byCountry)};
    window.fetch = async (url) => {
      const full = new URL(String(url), location.href);
      window.__fetchedFull.push(full.pathname + full.search);
      const file = full.pathname === "/" ? byCountry[full.searchParams.get("country") || ""] : null;
      if (!file) return new Response("", { status: 404 });
      const res = await window.__realFetch(file);
      return new Response(await res.text(), { status: 200, headers: { "content-type": "text/html" } });
    };
    true
  `);
}

async function codemind(options, byCountry) {
  const page = await browser.newPage("/test/fixtures/boards/codemind-romania.html");
  await page.eval("window.__realFetch = window.fetch.bind(window); true");
  await page.inject(...CM_SCRIPTS);
  await serveLists(page, byCountry);
  const started = await page.deliver({ type: "START_STREAM", options });
  assert.equal(started?.ok, true, "the adapter should start");
  await until(
    async () => (await page.sent()).some((m) => m.type === "FEED_STATUS" && m.status?.harvestComplete),
    "the harvest to finish",
    15000
  );
  return {
    jobs: (await page.sent()).filter((m) => m.type === "JOB_FOUND").map((m) => m.job),
    asked: await page.eval("window.__fetchedFull")
  };
}

const CM = (name) => `/test/fixtures/boards/codemind-${name}.html`;

await test("CodeMind Jobs: a country's list is read, exclusive jobs left out, the country vouched for", async () => {
  const { jobs, asked } = await codemind(
    { searchTitle: "Java", country: "Romania", region: "EU", autoScroll: false },
    { Romania: CM("romania"), "": CM("everywhere-java") }
  );
  // The country's list, and the unfiltered count it is checked against.
  assert.deepEqual(asked, ["/?q=Java&workplace=remote&country=Romania", "/?q=Java&workplace=remote"]);
  assert.deepEqual(
    jobs.map((j) => j.title),
    [
      "Java Middle Developer",
      "Java Engineer (Mid Level)",
      "Senior Full Stack Engineer (React / Next.js & Python / Java)",
      "Senior Java FS (React) Engineer (T7)"
    ],
    "the exclusive job has no employer to name, and is not streamed"
  );
  const [itransition, deciphex] = jobs;
  assert.equal(itransition.company, "Itransition");
  // "Remote · 6 countries" names none of them; the list names Romania.
  assert.equal(itransition.location, "Romania");
  // Its row says Ireland, and the site lists it under Romania too.
  assert.equal(deciphex.company, "Deciphex");
  assert.equal(deciphex.location, "Ireland, Romania");
  assert.deepEqual(deciphex.workplace, ["Remote"]);
  assert.match(deciphex.href, /^http:\/\/127\.0\.0\.1:\d+\/jobs\/java-engineer-mid-level-deciphex-6b0dbe089116455cddc3c929$/);
  assert.equal(deciphex.source, "codemind");
  assert.equal(deciphex.region, "EU");
});

await test("CodeMind Jobs: a country the site does not know reads Europe and vouches for nothing", async () => {
  const { jobs, asked } = await codemind(
    { searchTitle: "data engineer", country: "Atlantis", region: "EU", autoScroll: false },
    // The site answers an unknown country with the unfiltered list.
    { Atlantis: CM("everywhere"), "": CM("everywhere"), Europe: CM("europe") }
  );
  assert.deepEqual(asked, [
    "/?q=data+engineer&workplace=remote&country=Atlantis",
    "/?q=data+engineer&workplace=remote",
    "/?q=data+engineer&workplace=remote&country=Europe"
  ]);
  assert.deepEqual(
    jobs.map((j) => [j.company, j.location]),
    [["Bayer", "Spain"], ["Jane", "Canada"], ["Zyte", "Croatia"]],
    "each keeps only the place its row names, for the country rule to judge"
  );
});

await test("CodeMind Jobs: a US profile reads the United States, then the jobs open anywhere", async () => {
  const { jobs, asked } = await codemind(
    { searchTitle: "data engineer", country: "", region: "US", autoScroll: true },
    { "United States": CM("us"), Worldwide: CM("worldwide") }
  );
  assert.deepEqual(asked, [
    "/?q=data+engineer&workplace=remote&country=United+States",
    "/?q=data+engineer&workplace=remote&country=Worldwide"
  ]);
  assert.deepEqual(
    jobs.map((j) => [j.company, j.location]),
    [
      ["UnitedHealth Group", "US, United States"],
      ["CVS Health", "US, United States"],
      ["GovCIO", "US, United States"],
      ["Trust Wallet", "Anywhere, Worldwide"],
      ["EULER", "Anywhere, Worldwide"]
    ]
  );
  assert.ok(jobs.every((j) => j.region === "US"));
});

async function codemindDetail(fixture) {
  const page = await browser.newPage(CM(fixture));
  await page.inject(...CM_SCRIPTS);
  return page.deliver({ type: "SCRAPE_DETAIL" });
}

await test("CodeMind Jobs: a posting's description is read from under its heading", async () => {
  const detail = await codemindDetail("posting");
  assert.equal(detail.descriptionVia, "primary");
  assert.equal(detail.staleDetailClass, false);
  assert.ok(detail.descriptionText.startsWith("Work Environment"), detail.descriptionText.slice(0, 80));
  assert.ok(detail.descriptionText.length > 3000, String(detail.descriptionText.length));
  assert.ok(!detail.descriptionText.includes("Similar jobs"));
});

await test("CodeMind Jobs: a two-line posting gets the board's summary before it, never another job's text", async () => {
  const detail = await codemindDetail("posting-short");
  assert.equal(detail.descriptionVia, "primary");
  assert.ok(detail.descriptionText.startsWith("Develop high-quality software systems"), detail.descriptionText.slice(0, 80));
  assert.match(detail.descriptionText, /Required skills\s*Java/);
  assert.ok(detail.descriptionText.includes("We are looking for experienced developers"));
  assert.ok(!detail.descriptionText.includes("Itransition provides"), "the company card is not the posting");
  assert.ok(!detail.descriptionText.includes("Ruby on Rails"), "the similar jobs are not the posting");
});

// ---- Remotery -----------------------------------------------------------------
//
// No search: a title is turned into the site's own roles, and each role's lists
// are read for the profile's place, the whole world and its region.
const RM = (name) => `/test/fixtures/boards/remotery-${name}.html`;
const RM_SCRIPTS = ["workplace.js", "pagecheck.js", "applylink.js", "content-eu-kit.js", "content-remotery.js"];

async function remotery(options, routes) {
  const page = await browser.newPage(RM("everything"));
  const jobs = await harvest(page, {
    scripts: RM_SCRIPTS,
    options: { autoScroll: true, ...options },
    routes: { "/categories": RM("categories"), ...routes }
  });
  return { jobs, asked: (await page.eval("window.__fetchedFull")).slice(1) };
}

await test("Remotery: Romania's list, then the world's, then only the Europe-wide jobs of Europe's", async () => {
  const { jobs, asked } = await remotery(
    { searchTitle: "Data Engineer", country: "Romania", region: "EU" },
    {
      "/remote-data-engineer-jobs/romania-remote": RM("data-engineer-romania"),
      "/remote-data-engineer-jobs?location=anywhere": RM("data-engineer-anywhere"),
      "/remote-data-engineer-jobs/europe-remote": RM("data-engineer-europe")
    }
  );
  // Europe's page 2 is here the first again, "Next" link and all, as the site
  // answers for a page past the last: the walk ends rather than going round.
  assert.deepEqual(asked, [
    "/remote-data-engineer-jobs/romania-remote",
    "/remote-data-engineer-jobs?location=anywhere",
    "/remote-data-engineer-jobs/europe-remote",
    "/remote-data-engineer-jobs/europe-remote?page=2"
  ]);
  const [first] = jobs;
  assert.equal(first.title, "Senior Data Engineer");
  assert.equal(first.company, "Hyand Group");
  assert.equal(first.location, "Romania");
  assert.equal(first.source, "remotery");
  assert.equal(first.region, "EU");
  assert.match(first.href, /\/job\/remote-senior-data-engineer-at-hyand-group-in-romania-full-time-[0-9a-f]+$/);
  assert.ok(jobs.every((j) => /data engineer/i.test(j.title) && j.company));
  assert.equal(new Set(jobs.map((j) => j.href)).size, jobs.length, "a job on two lists is streamed once");
  assert.deepEqual([...new Set(jobs.map((j) => j.location))], ["Romania", "Anywhere in the World", "Europe"]);
});

await test("Remotery: a US profile reads the United States first", async () => {
  const { jobs, asked } = await remotery(
    { searchTitle: "Data Engineer", country: "", region: "US", autoScroll: false },
    { "/remote-data-engineer-jobs/united-states-remote": RM("data-engineer-us") }
  );
  assert.deepEqual(asked, ["/remote-data-engineer-jobs/united-states-remote"]);
  assert.ok(jobs.length > 0);
  assert.ok(jobs.every((j) => j.location === "United States" && j.region === "US"));
});

await test("Remotery: a US state is written with its country", async () => {
  const { jobs } = await remotery(
    { searchTitle: "Webchat Customer Service", country: "", region: "US", autoScroll: false },
    // No role is like it, so the list of every job is read.
    { "/remote-jobs/united-states-remote": RM("everything") }
  );
  assert.deepEqual(jobs.map((j) => [j.company, j.location]), [["TEKsystems", "Michigan, United States"]]);
});

await test("Remotery: a title is read in the roles the site files it under", async () => {
  const software = ["software-engineer", "backend-engineer", "full-stack-engineer", "frontend-engineer-web-developer"];
  for (const [searchTitle, roles] of [
    ["Senior Data Engineer", ["data-engineer"]],
    ["AWS Data Engineer", ["data-engineer"]],
    ["Fullstack Developer", ["full-stack-engineer"]],
    ["Software Engineer", software],
    ["Java Engineer", software],
    [".NET Developer", software],
    ["DevOps Engineer", ["devops-and-site-reliability-engineer-sre"]],
    ["ML Engineer", ["machine-learning-engineer"]],
    ["Mobile Developer", ["android-engineer", "ios-engineer", "software-engineer"]],
    ["Zookeeper", null]
  ]) {
    // Nothing is served, so every list is asked for once, the country's first.
    const { asked } = await remotery({ searchTitle, country: "Romania", region: "EU" }, {});
    const home = asked.filter((p) => p.endsWith("/romania-remote"));
    assert.deepEqual(home, roles ? roles.map((r) => `/remote-${r}-jobs/romania-remote`) : ["/remote-jobs/romania-remote"], searchTitle);
  }
});

await test("Remotery: a posting's own text and its own Apply link, never a similar job's", async () => {
  const page = await browser.newPage(RM("posting"));
  await page.inject(...RM_SCRIPTS);
  const detail = await page.deliver({ type: "SCRAPE_DETAIL" });
  assert.equal(detail.descriptionVia, "primary");
  assert.ok(detail.descriptionText.startsWith("This is a fully remote position"), detail.descriptionText.slice(0, 80));
  assert.deepEqual(detail.workplace, ["TELECOMMUTE"]);

  const apply = await page.eval("BidbotApplyLink.find()");
  assert.equal(apply.kind, "link");
  assert.match(apply.url, /^https:\/\/boards\.greenhouse\.io\/lucanetgroup\//);
  // A closed posting has no button; the similar jobs below still have theirs.
  const closed = await page.eval(`document.querySelector('main a[data-slot="button"]').remove(); BidbotApplyLink.find()`);
  assert.equal(closed.kind, "none");
});

await browser.close();
done();
