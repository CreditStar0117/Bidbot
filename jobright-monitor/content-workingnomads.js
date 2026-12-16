// Working Nomads (workingnomads.com), remote jobs worldwide — over half of
// them open to the USA — so it serves both markets. Loaded after
// content-eu-kit.js, which does the streaming, limits, title match and
// description reading.
//
// Nothing of the list is in the page's HTML: the board renders it from its
// own search index, and that is what is asked here, from the board's own tab:
//
//   POST /jobsapi/_search        an Elasticsearch query, JSON in, JSON out
//
// A record carries everything a card needs and more:
//
//   title, company               as shown
//   slug                         the posting, /jobs/<slug>
//   locations                    every country the job may be held from, by
//                                name — ["Romania"], or the long list a
//                                Europe-wide job carries, or ["Anywhere"]
//   position_type                "ft", "pt", "contract"
//   expired                      a job that is closed
//
// `locations` is the useful part: it is the same question the country rule
// asks, answered by the board, so the query below asks only for jobs a person
// in this country could hold — the country itself, plus the Europe-wide and
// anywhere lists it belongs to. The per-job rule still decides each card,
// which is what makes the strict setting work here as everywhere else.
//
// The query is a `match` on the title rather than a phrase: the board's index
// is the wide net, and the kit's own title rule is the narrow one. Results
// come back by relevance, which is why there is no sort.
//
// A posting's description is read on its page, where the board's JobPosting
// structured data carries it.
//
// Wrapped in a function so injecting it again cannot redeclare anything.

(() => {
  const SEARCH = "/jobsapi/_search";
  // One request per page of results; the kit stops the walk long before the
  // index runs out.
  const PAGE_SIZE = 50;

  // The lists a job carries when it is open beyond one country, per market. A
  // board that says "Anywhere" is open to everyone, "Europe" to a European,
  // "North America" to an American.
  const WIDE = {
    EU: ["Anywhere", "Worldwide", "Europe", "EMEA", "European Union", "EU"],
    US: ["Anywhere", "Worldwide", "North America"]
  };
  // How the board writes a country where it differs from the profile's name
  // for it. Each of the board's spellings is asked for: the USA also comes as
  // its two halves.
  const BOARD_NAMES = {
    "United States": ["USA", "USA - East", "USA - West"],
    "United Kingdom": ["UK"]
  };
  // A US profile that names no country is still after jobs held from the US.
  const HOME = { US: "United States" };

  async function search(origin, body) {
    try {
      const res = await fetch(`${origin}${SEARCH}`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!res.ok) return null;
      const data = await res.json();
      return Array.isArray(data?.hits?.hits) ? data.hits.hits : null;
    } catch {
      return null;
    }
  }

  function workingnomadsCards(hits, origin) {
    const cards = [];
    for (const hit of hits) {
      const job = hit?._source;
      if (!job?.title || !job?.slug || job.expired) continue;
      cards.push({
        title: String(job.title),
        company: job.company ? String(job.company) : null,
        href: `${origin}/jobs/${job.slug}`,
        // Every country the job may be held from, as the board lists them.
        location: [].concat(job.locations || []).join(", "),
        // Every job on this board is remote; it prints no work type of its own.
        workplace: []
      });
    }
    return cards;
  }

  // Jobs whose title is about this search and which this country can hold.
  // An EU profile with no country asks for every place, as before.
  function query(search, country, region, from) {
    const wide = WIDE[region] || WIDE.EU;
    const home = country || HOME[region] || "";
    const open = [...(BOARD_NAMES[home] || (home ? [home] : [])), ...wide].filter((p, i, all) => all.indexOf(p) === i);
    return {
      from,
      size: PAGE_SIZE,
      query: {
        bool: {
          must: [{ match: { title: search } }],
          must_not: [{ term: { expired: true } }],
          // With no country set, nothing is required of the place.
          ...(home
            ? { filter: [{ bool: { should: open.map((p) => ({ match_phrase: { locations: p } })), minimum_should_match: 1 } }] }
            : {})
        }
      }
    };
  }

  BidbotEuKit.run({
    key: "workingnomads",
    name: "Working Nomads",

    // Its list page; a posting is /jobs/<slug> too, which the visit queue
    // opens and closes on its own.
    isListPage: () => location.pathname.startsWith("/jobs"),

    async *pages(ctx) {
      const origin = location.origin;
      for (let page = 0; page < ctx.maxPages && ctx.active(); page++) {
        const hits = await search(origin, query(ctx.search, ctx.country, ctx.region, page * PAGE_SIZE));
        if (!hits) return;
        yield workingnomadsCards(hits, origin);
        // A short page is the end of the results.
        if (!ctx.autoScroll || hits.length < PAGE_SIZE) return;
        await ctx.sleep(400);
      }
    },

    detail: {
      selectors: [".job-page-description", ".job-description"]
    }
  });
})();
