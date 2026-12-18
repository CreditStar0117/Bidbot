// BestJobs (bestjobs.eu), Romania. Loaded after content-eu-kit.js, which does
// the streaming, limits, title match and description reading.
//
// The list page is a Next.js app that loads its cards from a JSON API, 24 at
// a time, paged by a cursor. The same API is read here directly, from inside
// the tab:
//
//   GET /api/proxy/v2/jobs?limit=24&locale=en&keyword=<q>&location[]=romania[&cursor=<c>]
//     -> { items: [{ title, companyName, slug, locations: [{ name }],
//                    workMode: "remote" | "hybrid" | "onsite" }], nextCursor }
//
// The API has no remote filter; workMode goes along with each card and the
// worker drops the hybrid and on-site ones.
//
// The results page embeds its first 24 cards, in the same shape, in
// __NEXT_DATA__ (props.pageProps.jobListCardsFromServer), and draws them as
// cards; both are fallbacks for when the API does not answer.
//
// A posting is /en/job/<slug>. Its description is .job-description, and the
// page's __NEXT_DATA__ carries the same text as job.description, and its work
// mode as job.remote and job.partialRemote (hybrid).
//
// Jobs with no employer are left out. They are reposts that link away to
// someone else's site (micro1.ai's AI-training gigs, in December 2026): the
// API gives an empty companyName and no employerId, and the posting names no
// company either. With no company, the duplicate rule has nothing to hold the
// job against and the collector refuses to save it.
//
// Wrapped in a function so injecting it again cannot redeclare anything.

(() => {
  BidbotEuKit.run({
    key: "bestjobs",
    name: "BestJobs",

    isListPage: () => /^\/(?:en\/)?(?:jobs|locuri-de-munca)/.test(location.pathname),

    async *pages(ctx) {
      let cursor = "";
      for (let page = 1; page <= ctx.maxPages && ctx.active(); page++) {
        const params = new URLSearchParams({ limit: "24", locale: "en", keyword: ctx.search });
        params.append("location[]", "romania");
        if (cursor) params.set("cursor", cursor);

        const data = await BidbotEuKit.getJson(`${location.origin}/api/proxy/v2/jobs?${params}`);
        if (!Array.isArray(data?.items)) {
          // The API moved or refused: the first page's cards are still on
          // the page, as data and as markup.
          if (page === 1) {
            const embedded = embeddedItems();
            yield embedded ? embedded.map(fromItem).filter(Boolean) : readCards(document);
          }
          return;
        }

        yield data.items.map(fromItem).filter(Boolean);

        cursor = data.nextCursor;
        if (!cursor) return;
      }
    },

    detail: {
      selectors: [".job-description"],
      embedded: () => postingData()?.description,
      // partialRemote is BestJobs' hybrid; neither flag is on-site.
      workplace: () => {
        const job = postingData();
        if (!job) return [];
        if (job.partialRemote === true) return ["hybrid"];
        if (job.remote === true) return ["remote"];
        if (job.remote === false) return ["onsite"];
        return [];
      }
    }
  });

  function postingData() {
    const script = document.getElementById("__NEXT_DATA__");
    return script ? JSON.parse(script.textContent)?.props?.pageProps?.job || null : null;
  }

  // One API item (or embedded one) as a card; an expired job or one with no
  // employer (see above) is none.
  function fromItem(item) {
    if (!item?.slug || item.expired === true) return null;
    const company = String(item.companyName || "").trim();
    if (!company) return null;
    return {
      title: item.title,
      company,
      href: `${location.origin}/en/job/${encodeURIComponent(item.slug)}`,
      location: (item.locations || []).map((l) => l?.name).filter(Boolean).join(", "),
      workplace: item.workMode || null
    };
  }

  function embeddedItems() {
    try {
      const items = JSON.parse(document.getElementById("__NEXT_DATA__")?.textContent || "null")
        ?.props?.pageProps?.jobListCardsFromServer?.items;
      return Array.isArray(items) && items.length ? items : null;
    } catch {
      return null;
    }
  }

  // The cards drawn on the page: each is a box with a full-size link over it,
  // labelled with the title. The company is the truncated bold line beside
  // the logo; the logo's own bold letter (shown when there is no image) is
  // not it. A card with no company line is a job with no employer, left out
  // as above.
  function readCards(root) {
    const cards = [];
    for (const link of root.querySelectorAll('a[href*="/job/"][aria-label]')) {
      const box = link.parentElement;
      const company = BidbotEuKit.textOf(box?.querySelector("span.truncate.font-semibold"));
      if (!company) continue;
      cards.push({
        title: link.getAttribute("aria-label"),
        company,
        href: BidbotEuKit.absolute(link.getAttribute("href")),
        // The card's work-mode line ("Remote").
        workplace: BidbotWorkplace.labelsIn(box)
      });
    }
    return cards;
  }
})();
