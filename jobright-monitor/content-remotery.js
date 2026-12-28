// Remotery (remotery.co), remote jobs worldwide, most of them in the USA.
// Loaded after content-eu-kit.js, which does the streaming, limits, title
// match and description reading. It serves both markets: which jobs a run
// reads is the profile's country, or its market's part of the world.
//
// The site has no text search. Every job is filed under one role, and a list
// is a role and a place, rendered on the server, 25 a page, newest first:
//
//   /remote-<role>-jobs/<place>-remote[?page=<n>]   "data-engineer", "romania"
//   /remote-<role>-jobs?location=anywhere           open to the whole world
//   /remote-jobs/<place>-remote                     every role
//   /categories                                     every role there is
//
// So the typed title is turned into roles (rolesFor), and the kit's title
// rule picks the jobs out of their lists. A card in one:
//
//   a[aria-label="<title> at <company>"][href^="/job/"]   covers the card
//   h3                                                    the title
//   the first tag after it    "Romania Only", "Michigan Only", "Europe",
//                             "Anywhere in the World"; one country's jobs
//                             carry its flag, <img alt="RO flag">
//   nav[aria-label="Pagination"] a[aria-label="Next page"]
//
// Follow that link, never count pages: a page past the last answers with the
// first. A place's list holds only the jobs of that place, so Romania's lacks
// the Europe-wide ones; those are in Europe's, among every European
// country's own.
//
// Wrapped in a function so injecting it again cannot redeclare anything.

(() => {
  const Kit = globalThis.BidbotEuKit;

  const HOME = { US: "United States", EU: "" };
  // Countries the site files under another name than the profile's.
  const SITE_NAMES = { "North Macedonia": "Macedonia" };
  const REGION = { US: "north-america", EU: "europe" };

  // A role's list whose titles stopped being about the search is left after
  // this many pages, and the next list is read.
  const MAX_DRY_PAGES = 3;
  const MAX_ROLES = 4;
  const PAGE_GAP_MS = 800;

  // ---- From a typed title to the site's roles --------------------------------

  // The site files software jobs under several roles, and has none for a
  // language: "Java Engineer" and "Software Engineer" are looked for in these.
  const SOFTWARE = ["software-engineer", "backend-engineer", "full-stack-engineer", "frontend-engineer-web-developer"];
  const MOBILE = ["android-engineer", "ios-engineer"];
  // Lists by contract rather than by role.
  const NOT_ROLES = new Set(["full-time", "part-time", "freelance", "internship"]);
  // Said of a job, not of its role.
  const RANKS = new Set(["senior", "sr", "junior", "jr", "mid", "middle", "level", "lead", "staff", "principal", "remote", "and"]);

  // The words of a title or a role, spelled one way.
  function wordsOf(text) {
    const s = String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\bfull ?stack\b/g, "fullstack")
      .replace(/\bfront ?end\b/g, "frontend")
      .replace(/\bback ?end\b/g, "backend")
      .replace(/\bdev ops\b/g, "devops")
      .replace(/\bml\b/g, "machine learning")
      .replace(/\b(developer|programmer|engineering)\b/g, "engineer");
    return new Set(s.split(" ").filter(Boolean));
  }

  const within = (some, all) => [...some].every((w) => all.has(w));

  // The roles a search is read in, best first; none when the site has no role
  // like it.
  function rolesFor(search, roles) {
    const typed = wordsOf(search);
    const want = new Set([...typed].filter((w) => !RANKS.has(w)));
    if (!want.size) return [];
    const known = roles.map((role) => ({ role, words: wordsOf(role) }));
    const have = (list) => list.filter((role) => roles.includes(role));

    if (want.has("mobile") && want.has("engineer")) return have([...MOBILE, "software-engineer"]);

    const exact = known.find((r) => r.words.size === want.size && within(want, r.words));
    if (exact) return exact.role === "software-engineer" ? have(SOFTWARE) : [exact.role];

    // "DevOps Engineer" in "devops-and-site-reliability-engineer-sre".
    const wider = known.filter((r) => within(want, r.words)).sort((a, b) => a.words.size - b.words.size);
    if (wider.length) return wider.slice(0, MAX_ROLES).map((r) => r.role);

    // "AWS Data Engineer" in "data-engineer"; "Java Engineer" is only an
    // "engineer", which is to say software.
    const narrower = known.filter((r) => within(r.words, want)).sort((a, b) => b.words.size - a.words.size);
    if (!narrower.length) return want.has("engineer") ? have(SOFTWARE) : [];
    const best = narrower.filter((r) => r.words.size === narrower[0].words.size);
    if (best.some((r) => r.role === "engineer" || r.role === "software-engineer")) return have(SOFTWARE);
    return best.slice(0, MAX_ROLES).map((r) => r.role);
  }

  async function readRoles(origin) {
    const doc = await Kit.getDocument(`${origin}/categories`);
    const roles = new Set();
    for (const a of doc?.querySelectorAll('a[href^="/remote-"]') || []) {
      const role = /^\/remote-([a-z0-9-]+)-jobs$/.exec(a.getAttribute("href"))?.[1];
      if (role && !NOT_ROLES.has(role)) roles.add(role);
    }
    return [...roles];
  }

  // ---- Lists and cards -------------------------------------------------------

  // The lists a run reads, in order: the country's own, the ones open to the
  // whole world, then its region's.
  function listsFor(ctx, origin, roles) {
    const country = ctx.country || HOME[ctx.region] || "";
    const region = REGION[ctx.region] || REGION.EU;
    const paths = roles.length ? roles.map((role) => `/remote-${role}-jobs`) : ["/remote-jobs"];
    const at = (place) => (path) => ({ url: `${origin}${path}/${place}-remote`, wideOnly: false });
    const anywhere = paths.map((path) => ({
      url: roles.length ? `${origin}${path}?location=anywhere` : `${origin}/100-percent-remote-jobs`,
      wideOnly: false
    }));
    if (!country) return [...paths.map(at(region)), ...anywhere];
    return [
      ...paths.map(at(Kit.slug(SITE_NAMES[country] || country, region))),
      ...anywhere,
      // Mostly other countries' own jobs, which this profile cannot hold.
      ...paths.map(at(region)).map((list) => ({ ...list, wideOnly: true }))
    ];
  }

  // "Romania Only" -> Romania; "Michigan Only", under the US flag -> "Michigan,
  // United States", since a state alone names no country (and Georgia names
  // the wrong one).
  function placeOf(tag) {
    const name = Kit.textOf(tag)
      .replace(/^[^\p{L}]+/u, "")
      .replace(/\s+only$/i, "");
    const flag = /^([A-Z]{2}) flag$/.exec(tag?.querySelector("img[alt]")?.getAttribute("alt") || "")?.[1] || null;
    const state = flag === "US" && name && !/^united states/i.test(name);
    return { location: state ? `${name}, United States` : name || null, oneCountry: !!flag };
  }

  function remoteryCards(doc, base) {
    const cards = [];
    for (const link of doc.querySelectorAll('a[aria-label][href^="/job/"]')) {
      const heading = link.parentElement?.querySelector("h3");
      const title = Kit.textOf(heading);
      const label = link.getAttribute("aria-label").replace(/\s+/g, " ").trim();
      // The eye button ("View job") links to the posting too.
      if (!title || !label.startsWith(`${title} at `)) continue;
      cards.push({
        title,
        company: label.slice(title.length + 4),
        href: Kit.absolute(link.getAttribute("href"), base),
        // Every job on this board is remote; it prints no work type of its own.
        workplace: [],
        ...placeOf(heading.nextElementSibling?.querySelector("span"))
      });
    }
    return cards;
  }

  Kit.run({
    key: "remotery",
    name: "Remotery",
    // Several lists to a run, some of a single page.
    maxPages: 30,

    // A posting is /job/<slug>.
    isListPage: () => location.pathname.startsWith("/remote-"),

    // The kit ends a run at a page with nothing new or a few with no matching
    // title. Here that ends one list and not the others, so only new, matching
    // cards are handed on, and the dry pages are counted per list.
    async *pages(ctx) {
      const origin = location.origin;
      const matches = Kit.titleMatcher(ctx.search);
      const roles = rolesFor(ctx.search, await readRoles(origin));
      const seen = new Set();
      const visited = new Set();
      let read = 0;

      for (const list of listsFor(ctx, origin, roles)) {
        let url = list.url;
        let dry = 0;
        // Never the same page twice, whatever a "Next" link says.
        while (url && !visited.has(url)) {
          visited.add(url);
          if (read >= ctx.maxPages || !ctx.active()) return;
          if (read) await ctx.sleep(PAGE_GAP_MS);
          const doc = await Kit.getDocument(url);
          read++;
          // A place the site has no jobs for has no page.
          if (!doc) break;

          const titled = remoteryCards(doc, url).filter((c) => matches(c.title));
          const cards = titled.filter((c) => !seen.has(c.href) && !(list.wideOnly && c.oneCountry));
          for (const card of cards) seen.add(card.href);
          if (cards.length) yield cards;
          if (!ctx.autoScroll) return;

          // With no role to narrow it, the list is every job there is, and
          // pages without a match are to be expected.
          dry = titled.length ? 0 : dry + 1;
          if (roles.length && dry >= MAX_DRY_PAGES) break;
          const next = doc.querySelector('nav[aria-label="Pagination"] a[aria-label="Next page"][href]');
          url = next ? Kit.absolute(next.getAttribute("href"), url) : null;
        }
      }
    },

    detail: {
      selectors: ["main .prose"],
      // Below the posting are other jobs' cards: never the description.
      dense: false
    }
  });

  // Those cards have Apply links of their own, straight to other employers'
  // forms. The posting's is the page's one button-styled link; without it (a
  // closed job) there is nothing to apply to.
  if (globalThis.BidbotApplyLink) {
    globalThis.BidbotApplyLink.board = (doc) => {
      if (!doc.querySelector("main .prose")) return null; // not a posting
      const own = [...doc.querySelectorAll('main a[data-slot="button"][href]')].find((a) => /^apply\b/i.test(Kit.textOf(a)));
      if (!own) return { kind: "none", url: doc.location?.href || null };
      const href = own.getAttribute("href");
      if (/^mailto:/i.test(href)) return { kind: "email", email: decodeURIComponent(href.slice(7).split("?")[0]), label: Kit.textOf(own) };
      return { kind: "link", url: Kit.absolute(href, doc.baseURI), label: Kit.textOf(own) };
    };
  }
})();
