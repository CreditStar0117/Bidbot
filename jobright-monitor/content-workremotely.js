// Work Remotely (workremotely.eu), remote jobs across Europe. Loaded after
// content-eu-kit.js, which does the streaming, limits, title match and
// description reading.
//
// This board is organised the way the country rule wants: every list is "the
// jobs open to someone living in X", checked against the posting rather than
// guessed from a city, so its Romania page is already the list BidBot would
// otherwise have to filter down to.
//
// Results are rendered on the server, one page per list, newest first:
//
//   /remote-jobs/<country>            the country's jobs ("romania")
//   /remote-jobs/<country>/<facet>    narrowed by field or skill ("data")
//   /                                 every country's newest, for a profile
//                                     with no country set
//
//   ul > li                           the card
//     a[href^="/jobs/"]               title, link /jobs/<slug>-<id>
//     span.text-subtlest              company
//     span.block                      where it hires ("Romania +15", "EU-wide")
//
// There is no search box and no paging: a list is one page of the newest, and
// ?q= and ?page= are ignored. What narrows it instead are the facet links the
// country page itself carries — data, python, java, engineering and the rest.
// They are read off that page rather than written down here, so a facet the
// board adds works without a change, and a search matching none of them just
// reads the country page.
//
// A posting's description is the section under "From the posting", with the
// page's JobPosting structured data behind it — which also carries
// applicantLocationRequirements, every country the job may be held from.
//
// Wrapped in a function so injecting it again cannot redeclare anything.

(() => {
  // "Romania" → "romania", "United Kingdom" → "united-kingdom". A country the
  // board does not keep a list for simply has no page, and the run falls back
  // to the newest of every country.
  const countrySlug = (country) =>
    String(country || "")
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");

  function workremotelyCards(root, base) {
    const cards = [];
    for (const link of root.querySelectorAll('a[href^="/jobs/"]')) {
      const item = link.closest("li");
      if (!item) continue;
      const spans = [...item.querySelectorAll("span")];
      // The last span is where it hires; the first is the company. A card with
      // only one span has no location, which the kit treats as unknown.
      const place = spans.length > 1 ? spans[spans.length - 1] : null;
      cards.push({
        title: BidbotEuKit.textOf(link),
        company: BidbotEuKit.textOf(spans.find((s) => s !== place)),
        href: BidbotEuKit.absolute(link.getAttribute("href"), base),
        location: BidbotEuKit.textOf(place)
      });
    }
    return cards;
  }

  // The facet pages worth following for this search: a facet whose slug is a
  // word of the search, or whose slug that word starts ("engineer" reaches
  // "engineering", "data" reaches "data"). Read off the country page.
  function facetsFor(doc, country, search, base) {
    const words = new Set(
      String(search || "")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 2)
    );
    if (!words.size) return [];
    const prefix = `/remote-jobs/${country}/`;
    const out = [];
    for (const link of doc.querySelectorAll(`a[href^="${prefix}"]`)) {
      const href = link.getAttribute("href");
      const slug = href.slice(prefix.length).replace(/\/$/, "");
      if (!slug || slug.includes("/")) continue;
      const parts = slug.split("-");
      const hit = [...words].some((w) => parts.some((p) => p === w || p.startsWith(w) || w.startsWith(p)));
      const url = BidbotEuKit.absolute(href, base);
      if (hit && !out.includes(url)) out.push(url);
    }
    return out;
  }

  BidbotEuKit.run({
    key: "workremotely",
    name: "Work Remotely",

    // The country and facet lists, and the home page, which is the same list
    // for every country. A posting is /jobs/<slug>.
    isListPage: () => location.pathname === "/" || location.pathname.startsWith("/remote-jobs"),

    async *pages(ctx) {
      const country = countrySlug(ctx.country);
      const origin = location.origin;
      const first = country ? `${origin}/remote-jobs/${country}` : `${origin}/`;

      let doc = await BidbotEuKit.getDocument(first);
      let base = first;
      let cards = doc ? workremotelyCards(doc, base) : [];

      // A country this board keeps no list for: its newest of everywhere,
      // which the per-job country rule then filters as it would any board.
      if (!cards.length && country) {
        base = `${origin}/`;
        doc = await BidbotEuKit.getDocument(base);
        cards = doc ? workremotelyCards(doc, base) : [];
      }
      if (!doc) return;
      yield cards;

      if (!ctx.autoScroll || !country) return;
      let read = 1;
      for (const url of facetsFor(doc, country, ctx.search, base)) {
        if (read >= ctx.maxPages || !ctx.active()) return;
        const page = await BidbotEuKit.getDocument(url);
        read++;
        if (!page) continue;
        yield workremotelyCards(page, url);
        await ctx.sleep(300);
      }
    },

    // No primary selector on purpose. The board shows its own summary of a
    // posting, while the JobPosting structured data carries the posting in
    // full — which is what a resume should be written from — so the kit's
    // structured-data step is the right source here, with the densest block
    // behind it if that ever goes.
  });
})();
