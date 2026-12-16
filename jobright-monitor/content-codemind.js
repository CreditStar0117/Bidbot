// CodeMind Jobs (jobs.codemind.site), software jobs in every country. Loaded
// after content-eu-kit.js, which does the streaming, limits, title match and
// description reading. It serves both markets: which jobs a run reads is the
// profile's country, or its market's part of the world when it sets none.
//
// The site is a React app, but every list is also served as plain HTML — the
// page a browser gets before the app takes over — and that is what is read
// here, from the board's own tab:
//
//   /?q=<title>&workplace=remote&country=<place>&page=<n>   10 jobs a page,
//                                                           newest first
//
// A row in it:
//
//   ul.jobs > li
//     a.row-title                    the title, and the posting's link
//     div.muted                      "Company · Category · Level · Type", or
//                                    "Exclusive Job · …" when the employer is
//                                    shown to members only
//     .chips span (the first)        "Remote Romania", "Remote · 6 countries",
//                                    "Remote · any country", "Hybrid US"
//   nav.pager a[rel=next]            the next page
//
// `country` is matched against every country the site has a job open to —
// more than its row shows: a job for "UK, Ireland or Romania" reads "Remote
// Ireland". So a job read from a country's list is open to that country by the
// board's own word, and its location says so, or the country rule would drop
// it for the one place its row names. The site does not widen a country to
// its regions: Romania's list leaves out the jobs open to EMEA or to anyone,
// so those lists are read after it. "Europe" is the other way round — every
// European country's jobs, not the Europe-wide ones — so it vouches for
// nothing and is read only by a profile that names no country.
//
// A country the site does not know (it spells some its own way: "Czech
// Republic") is not refused: the list comes back unfiltered. A run that
// names one compares the list's count with the unfiltered count, and on a
// match reads its market's part of the world instead, without vouching.
//
// Exclusive jobs are left out: with no employer to name, the duplicate rule
// has no company to hold the job against, the resume no company to write to,
// and the apply link is for members only.
//
// A posting's description sits under its "Job description" heading; the
// page's JobPosting structured data carries it too, as one paragraph.
//
// Wrapped in a function so injecting it again cannot redeclare anything.

(() => {
  const Kit = globalThis.BidbotEuKit;

  // The part of the world a market reads when its profile names no country,
  // and the lists open beyond one country that follow it.
  const HOME = { US: "United States", EU: "Europe" };
  const WIDE = { US: ["Worldwide"], EU: ["EMEA", "Worldwide"] };
  // The lists that say where a job may be held from. "Europe" is not one —
  // see above.
  const VOUCHES = (place) => place !== "Europe";

  // The categories the site prints where a row's company would be.
  const CATEGORIES = new Set([
    "mobile", "frontend", "backend", "full stack", "devops / sre", "data engineering", "ml / ai",
    "qa / test", "security", "embedded", "software engineer"
  ]);
  const EXCLUSIVE = /^exclusive job$/i;
  // The kit's shortest description (MIN_DESCRIPTION in content-eu-kit.js).
  const SHORT = 200;
  // "Remote Romania" → ["Remote", "Romania"]; "Remote · 6 countries" →
  // ["Remote", "6 countries"].
  const WORK_CHIP = /^(remote|hybrid|on-?site)\b\s*(?:·\s*)?(.*)$/i;

  function listUrl(origin, search, place, page) {
    const params = new URLSearchParams({ q: search, workplace: "remote" });
    if (place) params.set("country", place);
    if (page > 1) params.set("page", String(page));
    return `${origin}/?${params}`;
  }

  // "Showing 1–10 of 3,816 jobs · 83 new in the last 24 hours" → 3816; 0 when
  // the page has no such line.
  function totalOf(doc) {
    const line = [...(doc?.querySelectorAll("p") || [])].map(Kit.textOf).find((t) => /^showing\b/i.test(t));
    const match = line?.match(/\bof ([\d,]+) jobs?\b/i);
    return match ? Number(match[1].replace(/,/g, "")) : 0;
  }

  // One row as a card, or null for a row with nothing to visit or an
  // exclusive job. `vouch` is the list's place, when the list is one the
  // site filters by exactly.
  function cardOf(li, base, vouch) {
    const link = li.querySelector("a.row-title");
    const title = Kit.textOf(link);
    const href = Kit.absolute(link?.getAttribute("href"), base);
    if (!title || !href) return null;

    const meta = li.querySelector(":scope > div.muted");
    const named = Kit.textOf(meta?.querySelector('a[href^="/company/"]'));
    const first = Kit.textOf(meta).split("·")[0].trim();
    if (!named && EXCLUSIVE.test(first)) return null;
    const company = named || (first && !CATEGORIES.has(first.toLowerCase()) ? first : null);
    if (!company) return null;

    const chip = WORK_CHIP.exec(Kit.textOf(li.querySelector(".chips span")));
    const where = (chip?.[2] || "").trim();
    // "6 countries" names none of them; "any country" is anywhere.
    const place = /^any country$/i.test(where) ? "Anywhere" : /^\d+ countries$/i.test(where) ? "" : where;
    return {
      title,
      company,
      href,
      location: [...new Set([place, vouch].filter(Boolean))].join(", "),
      workplace: chip ? [chip[1]] : []
    };
  }

  function cardsOf(doc, base, vouch) {
    return [...doc.querySelectorAll("ul.jobs > li")].map((li) => cardOf(li, base, vouch)).filter(Boolean);
  }

  // The lists this run reads, in order: the country's own (or the market's
  // part of the world), then the ones open more widely.
  async function listsFor(ctx, origin) {
    const home = HOME[ctx.region] || HOME.EU;
    const wide = WIDE[ctx.region] || WIDE.EU;
    let own = ctx.country || home;
    let first = null;

    if (ctx.country && ctx.country !== home && !wide.includes(ctx.country)) {
      first = await Kit.getDocument(listUrl(origin, ctx.search, own, 1));
      const everywhere = await Kit.getDocument(listUrl(origin, ctx.search, "", 1));
      const total = totalOf(first);
      if (!first || (total && total === totalOf(everywhere))) {
        own = home;
        first = null;
      }
    }

    return [
      { place: own, vouch: VOUCHES(own) && own, first },
      ...wide.filter((p) => p !== own).map((place) => ({ place, vouch: place, first: null }))
    ];
  }

  Kit.run({
    key: "codemind",
    name: "CodeMind Jobs",
    // Ten jobs a page, so more pages than the kit's default for the same
    // number of cards.
    maxPages: 40,

    // The list is the home page and its searches; a posting is /jobs/<slug>.
    isListPage: () => location.pathname === "/",

    async *pages(ctx) {
      const origin = location.origin;
      let read = 0;
      for (const list of await listsFor(ctx, origin)) {
        for (let page = 1; read < ctx.maxPages && ctx.active(); page++) {
          const url = listUrl(origin, ctx.search, list.place, page);
          const doc = page === 1 && list.first ? list.first : await Kit.getDocument(url);
          if (!doc) break;
          read++;
          // A page of exclusive jobs only has nothing to stream, and the kit
          // takes an empty page for the end of the results — so it is passed
          // over rather than handed on.
          const cards = cardsOf(doc, url, list.vouch || "");
          if (cards.length) yield cards;
          if (!ctx.autoScroll || !doc.querySelector('nav.pager a[rel="next"]')) break;
          await ctx.sleep(400);
        }
        if (!ctx.autoScroll || read >= ctx.maxPages || !ctx.active()) return;
      }
    },

    detail: {
      selectors: [descriptionBlock],
      // The page around a posting is lists of other jobs, so the densest
      // block on it is never the posting: a page whose own text cannot be
      // found is left without a description rather than given theirs.
      dense: false
    }
  });

  // The block after a section's heading. The server's page has it as the
  // heading's next sibling; the app's puts the heading in the card's header,
  // beside a label ("As posted on …", "AI-generated summary"), and the text
  // in the part after that header. Never the next card: it has a heading of
  // its own.
  function sectionAfter(title) {
    const heading = [...document.querySelectorAll("h2")].find((h) => title.test(Kit.textOf(h)));
    let node = heading;
    for (let depth = 0; node && depth < 3; depth++, node = node.parentElement) {
      const next = node.nextElementSibling;
      if (!next || next.tagName === "SPAN") continue;
      return next.querySelector("h2") ? null : next;
    }
    return null;
  }

  // The posting's own text. Some postings are a line or two — less than the
  // kit counts as a description — and then the board's summary of the job and
  // its required skills ("At a glance") go before it, so a resume has more
  // than the line to be written to.
  function descriptionBlock() {
    const text = sectionAfter(/^job description$/i);
    if (!text || Kit.textOf(text).length >= SHORT) return text;
    const glance = sectionAfter(/^at a glance$/i);
    if (!glance) return text;
    const both = document.createElement("div");
    both.append(glance.cloneNode(true), text.cloneNode(true));
    return both;
  }
})();
