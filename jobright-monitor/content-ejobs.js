// eJobs (ejobs.ro). Loaded after content-eu-kit.js, which does the
// streaming, limits, title match and description reading.
//
// eJobs answers requests that are not a real browser with a Cloudflare page,
// and its results page renders most of its cards in the browser, so — unlike
// the other EU boards — the live page itself is read:
//
//   .job-card                                        the card
//     [data-testid="b2c-job-card-title-link"]        title, link /user/locuri-de-munca/<slug>/<id>
//     .job-card-content-middle__info--darker         company
//   a.jobs-list-paginator__button--next              the next page (/locuri-de-munca/remote/<q>/paginaN)
//
// The search opened is eJobs' remote list (/locuri-de-munca/remote/<q>, see
// background.js); its cards carry no work type.
//
// A page is scrolled until no more cards render, read, and then Next is
// pressed. eJobs is a Nuxt app, so that is an in-page navigation and this
// script carries on in the same tab.
//
// A posting's description is .jobs-show-main-description__content. Its
// summary rows each name themselves in a title attribute; "Mod de lucru"
// (work mode) holds Remote, Hibrid or La birou.
//
// Wrapped in a function so injecting it again cannot redeclare anything.

(() => {
  const EJOBS = {
    card: ".job-card",
    title: '[data-testid="b2c-job-card-title-link"]',
    company: ".job-card-content-middle__info--darker",
    place: ".job-card-content-middle__info:not(.job-card-content-middle__info--darker)",
    next: "a.jobs-list-paginator__button--next",
    summary: ".jobs-show-main-summaries__summary",
    summaryName: ".jobs-show-main-summaries__summary-prop[title]",
    summaryValue: ".jobs-show-main-summaries__summary-value"
  };

  // The posting's "Mod de lucru" row ("Work mode" on the English site), as
  // labels: "Remote", "Hibrid", "Remote, Hibrid".
  function ejobsWorkMode() {
    for (const row of document.querySelectorAll(EJOBS.summary)) {
      const name = row.querySelector(EJOBS.summaryName)?.getAttribute("title") || "";
      if (!/mod de lucru|work(?:ing)? mode|workplace/i.test(name)) continue;
      const value = BidbotEuKit.textOf(row.querySelector(EJOBS.summaryValue) || row);
      return value ? [value] : [];
    }
    return [];
  }

  const EJOBS_SCROLL_GAP_MS = 900;
  const EJOBS_PAGE_WAIT_MS = 15000;

  function ejobsCards(root) {
    const cards = [];
    for (const card of root.querySelectorAll(EJOBS.card)) {
      const link = card.querySelector(EJOBS.title);
      if (!link) continue;
      cards.push({
        title: BidbotEuKit.textOf(link),
        company: BidbotEuKit.textOf(card.querySelector(EJOBS.company)),
        href: BidbotEuKit.absolute(link.getAttribute("href")),
        location: BidbotEuKit.textOf(card.querySelector(EJOBS.place))
      });
    }
    return cards;
  }

  // Scrolls to the bottom until two passes in a row add no card.
  async function ejobsRenderAll(ctx) {
    let last = -1;
    for (let dry = 0; dry < 2 && ctx.active(); ) {
      window.scrollTo(0, document.documentElement.scrollHeight);
      await BidbotEuKit.sleep(EJOBS_SCROLL_GAP_MS);
      const count = document.querySelectorAll(EJOBS.card).length;
      dry = count === last ? dry + 1 : 0;
      last = count;
    }
  }

  // After Next: the address has moved on and the first card is a different one.
  async function ejobsNextPage() {
    const next = document.querySelector(EJOBS.next);
    if (!next) return false;
    const url = location.href;
    const first = document.querySelector(EJOBS.title)?.getAttribute("href");
    next.click();
    for (const until = Date.now() + EJOBS_PAGE_WAIT_MS; Date.now() < until; ) {
      await BidbotEuKit.sleep(400);
      const now = document.querySelector(EJOBS.title)?.getAttribute("href");
      if (location.href !== url && now && now !== first) {
        window.scrollTo(0, 0);
        return true;
      }
    }
    return false;
  }

  BidbotEuKit.run({
    key: "ejobs",
    name: "eJobs",

    isListPage: () => location.pathname.startsWith("/locuri-de-munca"),

    async *pages(ctx) {
      for (let page = 1; page <= ctx.maxPages && ctx.active(); page++) {
        if (ctx.autoScroll) await ejobsRenderAll(ctx);
        yield ejobsCards(document);
        if (!ctx.autoScroll || !ctx.active() || !(await ejobsNextPage())) return;
      }
    },

    detail: {
      selectors: [
        ".jobs-show-main-description__content",
        ".jobs-show-main-description",
        ".job-description-page__slide-main"
      ],
      workplace: ejobsWorkMode
    }
  });
})();
