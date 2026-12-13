// Hipo (hipo.ro). Loaded after content-eu-kit.js, which does the streaming,
// limits, title match and description reading.
//
// Hipo renders its results on the server, 20 to a page:
//
//   /locuri-de-munca/cautajob/Toate-Domeniile/Toate-Orasele/<q>[/<page>]
//   .job-item                        the card
//     a.job-title[title]             title (its title attribute), link
//                                    /locuri-de-munca/locuri_de_munca/<id>/<company>/<title>
//     .company-name                  company
//   a.page[rel="next"]               the next page
//
// Every page — the first too — is fetched and read as the server sent it.
// A posting's description is #anunt-content, with the page's JobPosting
// structured data behind it.
//
// Wrapped in a function so injecting it again cannot redeclare anything.

(() => {
  function hipoCards(root, base) {
    const cards = [];
    for (const item of root.querySelectorAll(".job-item")) {
      const link = item.querySelector("a.job-title");
      if (!link) continue;
      cards.push({
        title: link.getAttribute("title") || BidbotEuKit.textOf(link),
        company: BidbotEuKit.textOf(item.querySelector(".company-name")),
        href: BidbotEuKit.absolute(link.getAttribute("href"), base)
      });
    }
    return cards;
  }

  BidbotEuKit.run({
    key: "hipo",
    name: "Hipo",

    isListPage: () => location.pathname.includes("/cautajob"),

    async *pages(ctx) {
      let url = `${location.origin}/locuri-de-munca/cautajob/Toate-Domeniile/Toate-Orasele/${BidbotEuKit.slug(ctx.search)}`;
      for (let page = 1; url && page <= ctx.maxPages && ctx.active(); page++) {
        const doc = await BidbotEuKit.getDocument(url);
        if (!doc) return;
        yield hipoCards(doc, url);
        if (!ctx.autoScroll) return;
        const next = doc.querySelector('a.page[rel="next"]');
        url = next ? BidbotEuKit.absolute(next.getAttribute("href"), url) : null;
      }
    },

    detail: {
      selectors: ["#anunt-content"]
    }
  });
})();
