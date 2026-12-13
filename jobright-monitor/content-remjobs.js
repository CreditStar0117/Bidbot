// RemJobs (remjobs.works), Europe region. Loaded after content-eu-kit.js,
// which does the streaming, limits, title match and description reading.
//
// RemJobs' search is its home page, filled from a public JSON API, 15 a page:
//
//   GET /api/jobs?q=<q>&region=europe&page=<n>
//     -> { rows: [{ id, title, company: { slug, name }, city, cc, closed }],
//          page: { page, pages } }
//
// A row carries no link. A posting is /job/<company slug>/<title slug>-<id>,
// so the link is built that way — or taken from the page when the same job
// is on screen there.
//
// Posting pages are read by the kit's fallbacks: structured data first.
//
// Wrapped in a function so injecting it again cannot redeclare anything.

(() => {
  // Links on the page, by the 16-hex-digit id they end in.
  function remjobsLinksOnPage() {
    const links = new Map();
    for (const a of document.querySelectorAll('a[href^="/job/"]')) {
      const id = /-([0-9a-f]{16})\/?$/.exec(a.getAttribute("href"))?.[1];
      if (id && !links.has(id)) links.set(id, BidbotEuKit.absolute(a.getAttribute("href")));
    }
    return links;
  }

  BidbotEuKit.run({
    key: "remjobs",
    name: "RemJobs",

    isListPage: () => location.pathname === "/",

    async *pages(ctx) {
      for (let page = 1; page <= ctx.maxPages && ctx.active(); page++) {
        const params = new URLSearchParams({ q: ctx.search, region: "europe", page: String(page) });
        const data = await BidbotEuKit.getJson(`${location.origin}/api/jobs?${params}`);
        if (!Array.isArray(data?.rows)) return;

        const onPage = remjobsLinksOnPage();
        yield data.rows
          .filter((row) => row?.id && row.title && !row.closed)
          .map((row) => ({
            title: row.title,
            company: row.company?.name,
            href:
              onPage.get(row.id) ||
              `${location.origin}/job/${encodeURIComponent(row.company?.slug || "company")}/` +
                `${BidbotEuKit.slug(row.title, "job")}-${row.id}`,
            location: [row.city, row.cc].filter(Boolean).join(", ")
          }));

        if (!ctx.autoScroll || page >= (Number(data.page?.pages) || 0)) return;
      }
    },

    detail: {
      selectors: ["[data-job-description]", ".job-description", "article .prose", "main .prose"]
    }
  });
})();
