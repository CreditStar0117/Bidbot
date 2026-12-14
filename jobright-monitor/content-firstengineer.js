// FirstEngineer (firstengineer.work), engineering jobs across Europe. Loaded
// after content-eu-kit.js, which does the streaming, limits, title match and
// description reading.
//
// Results are rendered on the server, 25 to a page:
//
//   /jobs?q=<q>&remote=remote[&page=<n>]
//   article.c                        the card
//     h3 a[href^="/job/"]            title, link /job/<slug>-<id>
//     .m                             "Company · Place · posted today"
//     span.tag                       level, work type ("Remote", "Hybrid"), …
//
// remote=remote is its work filter ("On-site, hybrid or remote").
//   a[href*="page=<n+1>"]            the next page
//
// Every page is fetched and read as the server sent it. A posting carries its
// JobPosting structured data; .desc is its description on screen.
//
// Wrapped in a function so injecting it again cannot redeclare anything.

(() => {
  function firstengineerCards(root, base) {
    const cards = [];
    for (const card of root.querySelectorAll("article.c")) {
      const link = card.querySelector('h3 a[href^="/job/"]');
      if (!link) continue;
      const [company = "", place = ""] = BidbotEuKit.textOf(card.querySelector(".m")).split(" · ");
      cards.push({
        title: BidbotEuKit.textOf(link),
        company,
        href: BidbotEuKit.absolute(link.getAttribute("href"), base),
        location: place,
        workplace: [...card.querySelectorAll("span.tag")]
          .map((tag) => BidbotEuKit.textOf(tag))
          .filter((text) => BidbotWorkplace.isLabel(text))
      });
    }
    return cards;
  }

  function firstengineerHasPage(doc, n, base) {
    return [...doc.querySelectorAll('a[href*="page="]')].some(
      (a) => Number(new URL(a.getAttribute("href"), base).searchParams.get("page")) === n
    );
  }

  BidbotEuKit.run({
    key: "firstengineer",
    name: "FirstEngineer",

    isListPage: () => location.pathname.startsWith("/jobs"),

    async *pages(ctx) {
      for (let page = 1; page <= ctx.maxPages && ctx.active(); page++) {
        const params = new URLSearchParams({ q: ctx.search, remote: "remote" });
        if (page > 1) params.set("page", String(page));
        const url = `${location.origin}/jobs?${params}`;
        const doc = await BidbotEuKit.getDocument(url);
        if (!doc) return;
        yield firstengineerCards(doc, url);
        if (!ctx.autoScroll || !firstengineerHasPage(doc, page + 1, url)) return;
      }
    },

    detail: {
      selectors: [".desc"]
    }
  });
})();
