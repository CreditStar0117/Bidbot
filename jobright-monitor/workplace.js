// Remote only: whether a job is done remotely, read from what the board says.
//
// Runs in two places, as one file so they cannot drift apart:
//
//   - first in every board's content script injection (the manifest's lists
//     and ensureContentScript in background.js). A board script uses
//     labelsIn / labelNear / structured to collect what a card or posting
//     says about where the work is done, and sends that along as `workplace`.
//   - in background.js, which imports it. verdict() weighs that evidence with
//     the title, the location and the description, and a job that is hybrid
//     or on-site is dropped before anything is spent on it.
//
// Every board also asks its own search for remote jobs where it can (see the
// search URLs in background.js); this is the check behind that, for what the
// search lets through.
//
// Wrapped in a function, and a no-op once loaded, so injecting it twice cannot
// redeclare anything. It touches the DOM only when called, so the service
// worker can import it.

(() => {
  if (globalThis.BidbotWorkplace) return;

  // A job that offers remote alongside hybrid or office work — Built In's
  // "Remote or Hybrid" and "In-Office or Remote" — still names hybrid or
  // on-site, so it is not a remote role and is dropped. True keeps it,
  // because remote is one of its options.
  const MIXED_IS_REMOTE = false;

  // Lower case, accents off ("Mod de lucru: Hibrid", "de acasă"), one space.
  const plain = (s) =>
    String(s ?? "")
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();

  // ==========================================================================
  // Reading a label: "Remote", "Hybrid", "On-site", "In-Office or Remote",
  // "office" (DevJob), "onsite" (BestJobs), "Remote (de acasă)" (eJobs),
  // TELECOMMUTE (structured data).
  // ==========================================================================

  // Partly remote is hybrid, whatever else the label says.
  const PARTIAL = /\bpartial(?:ly)?[ -]?remote\b|\bpartialremote\b/;
  const HYBRID = /\bhybrid\b|\bhibrid\b/;
  // "home office" is working from home, so it is taken out before `office`
  // is read as the employer's office.
  const HOME_OFFICE = /\bhome[- ]?office\b/g;
  const ONSITE = /\bon[- ]?site\b|\bin[- ]?office\b|\bin the office\b|\bin[- ]?person\b|\boffice\b|\bla birou\b|\bla sediu(?:l)?\b/;
  const REMOTE = /\bremote(?:ly)?\b|\btelecommute\b|\btelework(?:ing)?\b|\bwork(?:ing)? from home\b|\bwfh\b|\bhomeoffice\b|\bde acasa\b|\bla distanta\b|\banywhere\b/;

  // "remote" | "hybrid" | "onsite" | null when the text says nothing about it.
  function classify(text) {
    const s = plain(text).replace(HOME_OFFICE, "homeoffice");
    if (!s) return null;
    const hybrid = HYBRID.test(s) || PARTIAL.test(s);
    const onsite = ONSITE.test(s);
    const remote = REMOTE.test(s.replace(PARTIAL, " "));
    if ((hybrid || onsite) && !(remote && MIXED_IS_REMOTE)) return hybrid ? "hybrid" : "onsite";
    return remote ? "remote" : null;
  }

  // A short text that is only a work-type label, perhaps with a place or a
  // date after it: "Remote", "Hybrid in Dallas, TX", "Remote • Today",
  // "In-Office or Remote", "100% Remote". Not "Remote Data Engineer" or
  // "Hybrid Cloud Architect" — a title or a name that starts with the word.
  const WORK = String.raw`(?:(?:fully|full|100 ?%|completely|partially)\s+)?(?:remote(?:ly)?|hybrid|hibrid|on-?site|on site|in-?office|in office|in-?person|in person|office|telecommute|work from home|wfh|home ?office|la birou|la sediu|de acasa|la distanta)(?:\s*\([a-z ]{1,24}\))?`;
  const LABEL = new RegExp(
    String.raw`^${WORK}(?:\s*(?:or|and|\/|&|,|\+|sau|si)\s*${WORK})*(?:\s+only)?(?:\s*(?:\bin\b|,|:|-|–|—|·|•|\||\()\s*.{0,60})?$`
  );
  const MAX_LABEL = 80;

  function isLabel(text) {
    const s = plain(text);
    return s.length > 0 && s.length <= MAX_LABEL && LABEL.test(s);
  }

  // ==========================================================================
  // Collecting labels from a page (content scripts)
  // ==========================================================================

  const textOf = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();

  // Every distinct label inside an element: the chips on a card, the
  // metadata row of a posting. An element with many children is a container,
  // not a chip, and its text is the chips run together anyway.
  function labelsIn(root) {
    const out = [];
    if (!root?.querySelectorAll) return out;
    for (const el of root.querySelectorAll("*")) {
      if (el.children.length > 3) continue;
      const text = textOf(el);
      if (text && text.length <= MAX_LABEL && isLabel(text) && !out.includes(text)) out.push(text);
    }
    return out;
  }

  // The label an icon stands beside: the first ancestor, a few levels up at
  // most, whose whole text is a label. Built In draws its work type this way.
  function labelNear(el, levels = 4) {
    for (let node = el?.parentElement, i = 0; node && i < levels; node = node.parentElement, i++) {
      const text = textOf(node);
      if (text) return isLabel(text) ? [text] : [];
    }
    return [];
  }

  // The posting's JobPosting structured data: jobLocationType TELECOMMUTE is
  // its remote flag. Some sites write raw newlines inside the JSON strings,
  // which JSON.parse refuses, so a second try flattens control characters.
  function structured(doc = globalThis.document) {
    const out = [];
    for (const script of doc?.querySelectorAll?.('script[type="application/ld+json"]') || []) {
      let data = null;
      for (const text of [script.textContent, script.textContent.replace(/[\u0000-\u001f]+/g, " ")]) {
        try {
          data = JSON.parse(text);
          break;
        } catch {
          // the flattened text, then the next script
        }
      }
      const items = [data, ...(data?.["@graph"] || [])].flat();
      const posting = items.find((d) => [].concat(d?.["@type"]).includes("JobPosting"));
      for (const type of [].concat(posting?.jobLocationType || [])) {
        if (type && !out.includes(String(type))) out.push(String(type));
      }
    }
    return out;
  }

  // ==========================================================================
  // The title
  // ==========================================================================

  // Labels a title carries apart from its words: "Data Engineer (Hybrid)",
  // "Principal Data Engineer-Remote", "Software Engineer, Remote",
  // "Remote position". Not "Hybrid Cloud Engineer".
  function titleLabels(title) {
    const t = plain(title);
    const out = [];
    for (const m of t.matchAll(/[(\[]([^)\]]{1,80})[)\]]/g)) {
      if (isLabel(m[1])) out.push(m[1].trim());
    }
    const rest = t.replace(/[(\[][^)\]]*[)\]]/g, " | ");
    const parts = rest.split(
      /\s+[-–—]\s+|\s*[|•·:;,\/]\s*|[-–—](?=\s*(?:fully |100 ?% )?(?:remote|hybrid|on-?site|on site|in-?office)\b)/
    );
    for (const part of parts) {
      const p = part.trim();
      if (p && isLabel(p)) out.push(p);
    }
    for (const m of t.matchAll(/\b((?:fully |100 ?% )?(?:remote|hybrid|on-?site|in-?office|in-?person))\s+(?:position|role|opportunity|job)\b/g)) {
      out.push(m[1]);
    }
    return out;
  }

  // ==========================================================================
  // The description
  //
  // Only statements that the job itself needs the office: a remote job can
  // mention a hybrid cloud, an on-site visit or the company's offices, and
  // none of that makes it hybrid. Each rule is [pattern, kind]; the kind is a
  // string, or a function of the match.
  // ==========================================================================

  const NUM = "(?:\\d|one|two|three|four|five)";
  const kindOf = (word) => (HYBRID.test(word) ? "hybrid" : "onsite");

  const REQUIREMENTS = [
    // "3 days a week in the office", "2-3 days per week onsite", "three days in-office"
    [
      new RegExp(
        String.raw`\b${NUM}(?:\s*(?:-|to|or)\s*${NUM})?\s*(?:\+\s*)?days?\s+(?:(?:a|per|each|every|\/)\s*week\s+)?(?:in|at|from|on)?\s*(?:the\s+|our\s+|an?\s+)?(?:office|on-?site|on site|in-?office|in-?person|hq|headquarters|campus)\b`
      ),
      "hybrid"
    ],
    // "this is a hybrid role", "the position is on-site", "this role is hybrid"
    [
      /\b(?:this|the)\s+(?:is\s+an?\s+|(?:role|position|job|opportunity)\s+is\s+(?:an?\s+)?)(?:fully\s+|100%\s+)?(hybrid|on-?site|on site|in-?office|in-?person|office-based)\b/,
      (m) => kindOf(m[1])
    ],
    // "hybrid role", "hybrid work schedule", "hybrid working arrangement"
    [/\bhybrid\s+(?:role|position|opportunity|schedule|(?:work|working)\s+(?:schedule|arrangement|model))\b/, "hybrid"],
    // "on-site role", "onsite only", "in-office position"
    [/\b(?:on-?site|on site|in-?office|in-?person)\s+(?:role|position|opportunity|only|requirement)\b/, "onsite"],
    // Labelled fields: "Work type: Hybrid", "Workplace: On-site", "Mod de lucru: Hibrid"
    [
      /\b(?:work\s*(?:type|model|mode|arrangement|setting|style|location|environment)|workplace(?:\s*type)?|location\s*type|job\s*type|remote\s*status|mod de lucru|tip(?:ul)? de lucru)\s*[:\-–]\s*(hybrid|hibrid|on-?site|on site|in-?office|in-?person|office|la birou|la sediu)\b/,
      (m) => kindOf(m[1])
    ],
    // "Location: Austin, TX (Hybrid)", "Location: Hybrid - NYC"
    [/\blocation\s*:\s*(?:[^:.;]{0,50}?[(\-–|,]\s*)?(hybrid|on-?site|in-?office)\b/, (m) => kindOf(m[1])],
    // "not a remote role", "remote work is not available"
    [
      /\b(?:not a remote (?:role|position|job|opportunity)|(?:role|position|job) is not remote|remote (?:work )?is not (?:available|an option|possible|offered)|no remote (?:work|option)s? (?:is |are )?(?:available|offered|possible)|not (?:open|eligible) (?:to|for) remote)\b/,
      "onsite"
    ],
    // "must be on-site", "required to work in the office" — unless it is
    // only now and then
    [
      /\b(?:must|required to|requires you to|expected to|need to|needs to|will need to)\s+(?:be\s+)?(?:able\s+to\s+)?(?:work\s+|report\s+)?(?:on-?site|on site|in-?office|in the office|in-?person|from (?:our|the) office)\b(?!\s+(?:occasionally|as needed|when needed|quarterly|annually|once|for (?:occasional|quarterly|annual|team)))/,
      "onsite"
    ],
    // "within commuting distance", "local candidates only"
    [/\bcommut(?:e|ing|able) distance\b|\blocal candidates only\b|\bmust (?:be local|live within)\b/, "onsite"],
    // Romanian: "program hibrid", "3 zile pe săptămână la birou", "activitatea se desfășoară la sediu"
    [
      new RegExp(
        String.raw`\b(?:program(?:ul)? (?:de lucru )?hibrid|regim hibrid|${NUM}\s*zile?\s*(?:pe|\/)\s*saptamana\s*(?:la birou|la sediu|in birou)|activitate(?:a)? (?:se desfasoara )?la sediu)\b`
      ),
      "hybrid"
    ]
  ];

  // { workplace: "hybrid" | "onsite", text } for the first rule the
  // description meets, with the words that met it; null for none.
  function requirement(description) {
    const s = plain(description);
    if (!s) return null;
    for (const [re, kind] of REQUIREMENTS) {
      const m = re.exec(s);
      if (m) return { workplace: typeof kind === "function" ? kind(m) : kind, text: m[0] };
    }
    return null;
  }

  // ==========================================================================
  // The verdict (background.js)
  // ==========================================================================

  // `labels` are what the board says (card chips, page data, structured data);
  // `title`, `location` and `description` are read for what they say too.
  //
  // Anything that says hybrid or on-site decides: the job is not remote.
  // Otherwise anything that says remote makes it remote, and a job nothing
  // speaks for is left to the board's own remote search (remote: null).
  function verdict({ labels = [], title = "", location = "", description = "" } = {}) {
    const seen = [];
    for (const label of [].concat(labels).filter(Boolean)) {
      const workplace = classify(label);
      if (workplace) seen.push({ workplace, via: "label", text: String(label) });
    }
    for (const label of titleLabels(title)) {
      const workplace = classify(label);
      if (workplace) seen.push({ workplace, via: "title", text: label });
    }
    const place = classify(location);
    if (place) seen.push({ workplace: place, via: "location", text: String(location) });
    const required = requirement(description);
    if (required) seen.push({ ...required, via: "description" });

    const against = seen.find((s) => s.workplace !== "remote");
    if (against) return { remote: false, ...against };
    const remote = seen.find((s) => s.workplace === "remote");
    if (remote) return { remote: true, ...remote };
    return { remote: null, workplace: null, via: null, text: null };
  }

  globalThis.BidbotWorkplace = {
    MIXED_IS_REMOTE,
    classify,
    isLabel,
    labelsIn,
    labelNear,
    structured,
    titleLabels,
    requirement,
    verdict
  };
})();
