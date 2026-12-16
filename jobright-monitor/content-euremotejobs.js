// EU Remote Jobs (euremotejobs.com), remote jobs filed by the region they
// hire in. Loaded after content-eu-kit.js, which does the streaming, limits,
// title match and description reading.
//
// A WordPress job board, rendered on the server, so every page below is
// fetched and read as the server sent it:
//
//   /jobs/?search_keywords=<q>&search_region=<country>   the search
//   /job-region/<country>/[page/<n>/]                    the whole region,
//                                                        newest first, 40 a page
//
//   a.job-card-link                  the card, wrapping the whole tile
//     h2.job-title                   title
//     .company-name                  company
//     .meta-location                 where it hires, as a list of countries
//                                    ("Italy, Poland, Romania, Spain, UK")
//     .meta-type                     "Full Time", "Part Time", "Contract"
//   a.page-numbers.next              the next page of a region
//
// The search is asked first because it is in relevance order and already cut
// to the country; it carries no next link, so the region's own pages follow
// it for depth, and the kit stops those once three in a row match no title.
//
// The site refuses a plain request — it sits behind Cloudflare — which is why
// every fetch here is made from the board's own tab, the way the kit does it
// everywhere.
//
// A posting's description is .single_job_listing, with the page's JobPosting
// structured data behind it.
//
// Wrapped in a function so injecting it again cannot redeclare anything.

(() => {
  // "Romania" → "romania". The board files the UK as "uk"; a country it has
  // no region for simply matches nothing, and the search runs unfiltered.
  const regionSlug = (country) =>
    String(country || "")
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");

  function euremoteCards(root, base) {
    const cards = [];
    for (const link of root.querySelectorAll("a.job-card-link")) {
      const title = BidbotEuKit.textOf(link.querySelector("h2.job-title"));
      if (!title) continue;
      cards.push({
        title,
        company: BidbotEuKit.textOf(link.querySelector(".company-name")),
        href: BidbotEuKit.absolute(link.getAttribute("href"), base),
        location: BidbotEuKit.textOf(link.querySelector(".meta-location")),
        // The board prints no work type on a card — every job on it is
        // remote — so nothing is claimed here and the posting decides.
        workplace: []
      });
    }
    return cards;
  }

  BidbotEuKit.run({
    key: "euremotejobs",
    name: "EU Remote Jobs",

    // The search and the region lists. A posting is /job/<slug>/.
    isListPage: () => location.pathname.startsWith("/jobs") || location.pathname.startsWith("/job-region"),

    async *pages(ctx) {
      const origin = location.origin;
      const region = regionSlug(ctx.country);

      // The search: already in relevance order and already cut to the country.
      const params = new URLSearchParams({ search_keywords: ctx.search });
      if (region) params.set("search_region", region);
      const search = `${origin}/jobs/?${params}`;
      const searched = await BidbotEuKit.getDocument(search);
      if (searched) yield euremoteCards(searched, search);
      if (!ctx.autoScroll) return;

      // Then the region itself, page by page, for what the search's own cap
      // left out. Without a country there is no region list to walk.
      if (!region) return;
      let url = `${origin}/job-region/${region}/`;
      for (let page = 2; url && page <= ctx.maxPages && ctx.active(); page++) {
        await ctx.sleep(400);
        const doc = await BidbotEuKit.getDocument(url);
        if (!doc) return;
        yield euremoteCards(doc, url);
        const next = doc.querySelector("a.page-numbers.next, .nav-links a.next");
        url = next ? BidbotEuKit.absolute(next.getAttribute("href"), url) : null;
      }
    },

    detail: {
      selectors: [".single_job_listing"]
    }
  });
})();
