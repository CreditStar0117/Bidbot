// Country only: whether a remote job is open to someone living in the
// profile's country, read from where the board says the job is.
//
// Remote does not mean remote from anywhere. A board's remote search returns
// "Senior Software Engineer · Berlin, Germany · Remote" beside "· Europe ·
// Remote": the first is remote inside Germany, open to people who already
// live and may work there, and an application from Bucharest is thrown away
// at the first screen. This file is the rule that tells the two apart, so a
// generation is never spent on the first kind.
//
// Written as a sibling of workplace.js and used the same way: the service
// worker imports it, verdict() weighs the card's location, the title and the
// posting's own text, and a job anchored to another country is dropped before
// its link is opened. It touches no DOM and defines one global.
//
// The rule, in one line: a job is open to the profile's country when the
// places it names include that country, or a region that country is part of
// ("Europe", "EU", "EMEA", "anywhere"; strict leaves out "anywhere"). A job
// that names only other places is not. A card that names no place is judged
// by the posting's own location line ("Location: Remote UK"); a job that
// names nothing recognisable anywhere is kept — the same benefit of the
// doubt workplace.js gives.

(() => {
  if (globalThis.BidbotCountry) return;

  // Lower case, accents off ("București", "România"), one space.
  const plain = (s) =>
    String(s ?? "")
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();

  // ==========================================================================
  // Places
  //
  // Each country lists the names a board writes it under and the cities that
  // stand for it on a card ("Paris, France" is matched twice; "Paris" alone
  // still is). The lists are the places these boards actually print, not a
  // gazetteer: a city nobody posts from would only add a word to collide on.
  //
  // Two-letter codes are not here. "DE" as a word appears in Dutch, French
  // and Spanish addresses ("Rue de …"), and a card that gives only a code
  // gives its country name somewhere too.
  // ==========================================================================

  const COUNTRIES = {
    Romania: ["romania", "bucharest", "bucuresti", "cluj", "cluj-napoca", "timisoara", "iasi", "brasov", "constanta", "sibiu", "oradea", "craiova", "galati", "ploiesti", "arad", "pitesti", "bacau", "targu mures", "braila"],
    Poland: ["poland", "polska", "warsaw", "warszawa", "krakow", "cracow", "wroclaw", "gdansk", "poznan", "lodz", "katowice", "szczecin", "lublin"],
    Germany: ["germany", "deutschland", "berlin", "munich", "munchen", "hamburg", "frankfurt", "cologne", "koln", "stuttgart", "dusseldorf", "dortmund", "leipzig", "nuremberg", "nurnberg", "hannover", "karlsruhe"],
    France: ["france", "paris", "lyon", "marseille", "toulouse", "bordeaux", "lille", "nantes", "nice", "strasbourg", "montpellier", "rennes"],
    Spain: ["spain", "espana", "madrid", "barcelona", "valencia", "seville", "sevilla", "malaga", "bilbao", "zaragoza", "alicante", "palma"],
    Portugal: ["portugal", "lisbon", "lisboa", "porto", "braga", "coimbra", "faro"],
    Italy: ["italy", "italia", "rome", "roma", "milan", "milano", "turin", "torino", "naples", "napoli", "bologna", "florence", "firenze", "venice", "venezia"],
    Netherlands: ["netherlands", "holland", "nederland", "amsterdam", "rotterdam", "the hague", "den haag", "utrecht", "eindhoven", "groningen"],
    Belgium: ["belgium", "belgie", "belgique", "brussels", "bruxelles", "antwerp", "antwerpen", "ghent", "gent", "leuven", "liege"],
    Luxembourg: ["luxembourg", "luxemburg"],
    Ireland: ["ireland", "eire", "dublin", "cork", "galway", "limerick"],
    "United Kingdom": ["united kingdom", "great britain", "britain", "england", "scotland", "wales", "northern ireland", "london", "manchester", "birmingham", "edinburgh", "glasgow", "bristol", "leeds", "cambridge", "oxford", "belfast", "cardiff", "liverpool", "sheffield", "newcastle"],
    Austria: ["austria", "osterreich", "vienna", "wien", "graz", "linz", "salzburg", "innsbruck"],
    Switzerland: ["switzerland", "schweiz", "suisse", "zurich", "geneva", "geneve", "basel", "bern", "lausanne", "lugano", "zug"],
    Czechia: ["czechia", "czech republic", "cesko", "prague", "praha", "brno", "ostrava"],
    Slovakia: ["slovakia", "slovensko", "bratislava", "kosice"],
    Hungary: ["hungary", "magyarorszag", "budapest", "debrecen", "szeged"],
    Bulgaria: ["bulgaria", "sofia", "plovdiv", "varna", "burgas"],
    Greece: ["greece", "hellas", "athens", "athina", "thessaloniki", "patras", "heraklion"],
    Croatia: ["croatia", "hrvatska", "zagreb", "split", "rijeka", "osijek"],
    Slovenia: ["slovenia", "slovenija", "ljubljana", "maribor"],
    Serbia: ["serbia", "srbija", "belgrade", "beograd", "novi sad", "nis"],
    "Bosnia and Herzegovina": ["bosnia", "herzegovina", "sarajevo", "banja luka", "mostar"],
    "North Macedonia": ["north macedonia", "macedonia", "skopje"],
    Albania: ["albania", "shqiperi", "tirana", "tirane"],
    Montenegro: ["montenegro", "podgorica"],
    Kosovo: ["kosovo", "pristina", "prishtina"],
    Moldova: ["moldova", "chisinau", "kishinev"],
    Ukraine: ["ukraine", "kyiv", "kiev", "lviv", "kharkiv", "odesa", "odessa", "dnipro"],
    Denmark: ["denmark", "danmark", "copenhagen", "kobenhavn", "aarhus", "odense", "aalborg"],
    Sweden: ["sweden", "sverige", "stockholm", "gothenburg", "goteborg", "malmo", "uppsala", "lund"],
    Norway: ["norway", "norge", "oslo", "bergen", "trondheim", "stavanger"],
    Finland: ["finland", "suomi", "helsinki", "espoo", "tampere", "turku", "oulu"],
    Iceland: ["iceland", "island", "reykjavik"],
    Estonia: ["estonia", "eesti", "tallinn", "tartu"],
    Latvia: ["latvia", "latvija", "riga"],
    Lithuania: ["lithuania", "lietuva", "vilnius", "kaunas", "klaipeda"],
    Cyprus: ["cyprus", "nicosia", "limassol", "larnaca", "paphos"],
    Malta: ["malta", "valletta", "sliema", "birkirkara"],
    Turkey: ["turkey", "turkiye", "istanbul", "ankara", "izmir", "antalya"],
    Israel: ["israel", "tel aviv", "jerusalem", "haifa", "herzliya"],
    "United States": ["united states", "usa", "u.s.a", "u.s.", "america", "new york", "nyc", "san francisco", "bay area", "los angeles", "seattle", "boston", "chicago", "austin", "denver", "atlanta", "miami", "dallas", "houston", "san diego", "portland", "phoenix", "washington dc", "silicon valley"],
    Canada: ["canada", "toronto", "vancouver", "montreal", "ottawa", "calgary", "waterloo"],
    Mexico: ["mexico", "mexico city", "guadalajara", "monterrey"],
    Brazil: ["brazil", "brasil", "sao paulo", "rio de janeiro", "belo horizonte", "curitiba"],
    Argentina: ["argentina", "buenos aires", "cordoba", "rosario"],
    Colombia: ["colombia", "bogota", "medellin", "cali"],
    Chile: ["chile", "santiago"],
    India: ["india", "bangalore", "bengaluru", "hyderabad", "mumbai", "pune", "delhi", "noida", "gurgaon", "gurugram", "chennai"],
    Pakistan: ["pakistan", "karachi", "lahore", "islamabad"],
    Philippines: ["philippines", "manila", "cebu", "makati"],
    Indonesia: ["indonesia", "jakarta", "bandung"],
    Vietnam: ["vietnam", "viet nam", "hanoi", "ho chi minh"],
    Singapore: ["singapore"],
    Japan: ["japan", "tokyo", "osaka", "kyoto"],
    China: ["china", "beijing", "shanghai", "shenzhen", "hong kong"],
    "South Korea": ["south korea", "korea", "seoul"],
    Australia: ["australia", "sydney", "melbourne", "brisbane", "perth", "canberra"],
    "New Zealand": ["new zealand", "auckland", "wellington"],
    "South Africa": ["south africa", "cape town", "johannesburg", "pretoria", "durban"],
    Nigeria: ["nigeria", "lagos", "abuja"],
    Kenya: ["kenya", "nairobi"],
    Egypt: ["egypt", "cairo", "alexandria"],
    Morocco: ["morocco", "casablanca", "rabat", "marrakech"],
    "United Arab Emirates": ["united arab emirates", "uae", "dubai", "abu dhabi"],
    "Saudi Arabia": ["saudi arabia", "riyadh", "jeddah"],
    Georgia: ["tbilisi"],
    Armenia: ["armenia", "yerevan"],
    Kazakhstan: ["kazakhstan", "almaty", "astana"]
  };

  // Which countries a region name stands for. A card that says "Europe" is
  // open to every European country on it, so a European candidate keeps it;
  // "Nordics" or "DACH" is a region too, and keeps nobody outside it.
  //
  // ANY is every country at once: "remote worldwide" excludes no one.
  const ANY = "*";

  const EU = [
    "Austria", "Belgium", "Bulgaria", "Croatia", "Cyprus", "Czechia", "Denmark", "Estonia", "Finland",
    "France", "Germany", "Greece", "Hungary", "Ireland", "Italy", "Latvia", "Lithuania", "Luxembourg",
    "Malta", "Netherlands", "Poland", "Portugal", "Romania", "Slovakia", "Slovenia", "Spain", "Sweden"
  ];
  const EUROPE = [
    ...EU, "United Kingdom", "Switzerland", "Norway", "Iceland", "Serbia", "Bosnia and Herzegovina",
    "North Macedonia", "Albania", "Montenegro", "Kosovo", "Moldova", "Ukraine", "Turkey"
  ];
  const CEE = [
    "Bulgaria", "Croatia", "Czechia", "Estonia", "Hungary", "Latvia", "Lithuania", "Poland", "Romania",
    "Serbia", "Slovakia", "Slovenia", "Ukraine", "Moldova", "Bosnia and Herzegovina", "North Macedonia", "Albania"
  ];

  const REGIONS = {
    anywhere: ANY,
    worldwide: ANY,
    "world wide": ANY,
    global: ANY,
    globally: ANY,
    international: ANY,
    "fully distributed": ANY,
    "any country": ANY,
    "any timezone": ANY,
    "any time zone": ANY,
    europe: EUROPE,
    european: EUROPE,
    europa: EUROPE,
    "european union": EU,
    eu: EU,
    "e.u.": EU,
    eea: [...EU, "Norway", "Iceland"],
    "european economic area": [...EU, "Norway", "Iceland"],
    emea: [...EUROPE, "Israel", "United Arab Emirates", "Saudi Arabia", "South Africa", "Nigeria", "Kenya", "Egypt", "Morocco"],
    cee: CEE,
    "central and eastern europe": CEE,
    "eastern europe": CEE,
    "central europe": ["Austria", "Czechia", "Germany", "Hungary", "Poland", "Slovakia", "Slovenia", "Switzerland"],
    "western europe": ["Belgium", "France", "Ireland", "Luxembourg", "Netherlands", "United Kingdom"],
    "southern europe": ["Croatia", "Cyprus", "Greece", "Italy", "Malta", "Portugal", "Slovenia", "Spain"],
    "northern europe": ["Denmark", "Estonia", "Finland", "Iceland", "Ireland", "Latvia", "Lithuania", "Norway", "Sweden"],
    nordics: ["Denmark", "Finland", "Iceland", "Norway", "Sweden"],
    nordic: ["Denmark", "Finland", "Iceland", "Norway", "Sweden"],
    scandinavia: ["Denmark", "Norway", "Sweden"],
    baltics: ["Estonia", "Latvia", "Lithuania"],
    benelux: ["Belgium", "Netherlands", "Luxembourg"],
    dach: ["Germany", "Austria", "Switzerland"],
    iberia: ["Spain", "Portugal"],
    balkans: ["Albania", "Bosnia and Herzegovina", "Bulgaria", "Croatia", "Greece", "Kosovo", "Montenegro", "North Macedonia", "Romania", "Serbia", "Slovenia"],
    uk: ["United Kingdom"],
    "u.k.": ["United Kingdom"],
    us: ["United States"],
    "u.s.": ["United States"],
    "north america": ["United States", "Canada", "Mexico"],
    namer: ["United States", "Canada"],
    "latin america": ["Mexico", "Brazil", "Argentina", "Colombia", "Chile"],
    latam: ["Mexico", "Brazil", "Argentina", "Colombia", "Chile"],
    "south america": ["Brazil", "Argentina", "Colombia", "Chile"],
    apac: ["Australia", "New Zealand", "Singapore", "Japan", "China", "South Korea", "India", "Indonesia", "Philippines", "Vietnam"],
    "asia pacific": ["Australia", "New Zealand", "Singapore", "Japan", "China", "South Korea", "India", "Indonesia", "Philippines", "Vietnam"],
    apj: ["Australia", "New Zealand", "Singapore", "Japan", "India"],
    mena: ["United Arab Emirates", "Saudi Arabia", "Egypt", "Morocco", "Israel", "Turkey"],
    africa: ["South Africa", "Nigeria", "Kenya", "Egypt", "Morocco"]
  };

  // Longest name first, so "united states" is read before "united" could be,
  // and "north macedonia" before "macedonia". Each becomes a whole-word
  // pattern: "ro" is not matched inside "rome", nor "us" inside "austria".
  const WORD = (name) => new RegExp(String.raw`(?:^|[^a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`);

  const PLACES = [
    ...Object.entries(COUNTRIES).flatMap(([country, names]) =>
      names.map((name) => ({ name, countries: [country], kind: "country" }))
    ),
    ...Object.entries(REGIONS).map(([name, countries]) => ({ name, countries, kind: "region" }))
  ]
    .sort((a, b) => b.name.length - a.name.length)
    .map((place) => ({ ...place, re: WORD(place.name) }));

  // Every place a text names, longest name first and each stretch of the text
  // claimed once — "Cluj-Napoca, Romania" is Romania, named twice, not two
  // places; "Paris, France" is France. Returns [{ name, countries, kind }].
  function placesIn(text) {
    let s = plain(text);
    if (!s) return [];
    const out = [];
    for (const place of PLACES) {
      if (!place.re.test(s)) continue;
      out.push({ name: place.name, countries: place.countries, kind: place.kind });
      // Blanked rather than removed, so the words either side stay apart.
      s = s.replace(new RegExp(place.re.source, "g"), (m) => m.replace(/[a-z0-9]/g, " "));
    }
    return out;
  }

  // Loose: the place leaves the country in. A region counts — "Europe" is
  // open to a Romanian.
  const covers = (place, country) => place.countries === ANY || place.countries.includes(country);

  // The place *is* the country. "Bucharest" and "Romania" are; "Europe",
  // "EU" and "anywhere" are not, however much they include it.
  const names = (place, country) => place.kind === "country" && place.countries[0] === country;

  // A region the country is part of, short of the whole world: "Europe",
  // "EU", "EEA", "EMEA", "CEE" for Romania. "Anywhere" is not one.
  const within = (place, country) =>
    place.kind === "region" && place.countries !== ANY && place.countries.includes(country);

  // Strict: the country itself, or a region it is part of short of the
  // world. "Romania" and "Europe" are; "Germany" and "worldwide" are not.
  // Loose: anything that leaves the country in.
  const accepts = (place, country, strict) =>
    strict ? names(place, country) || within(place, country) : covers(place, country);

  // ==========================================================================
  // The title
  //
  // "(Remote, Germany)", "Senior Backend Engineer – Poland", "Senior Software
  // Engineer, Applied AI (Remote from Poland)". Only what a title sets off —
  // brackets, a dash, a comma — is read, so "Greece" in a company's name or
  // "Java Developer with German" is not taken for a place.
  // ==========================================================================

  function titlePlaces(title) {
    const t = plain(title);
    if (!t) return [];
    const parts = [];
    for (const m of t.matchAll(/[(\[]([^)\]]{1,80})[)\]]/g)) parts.push(m[1]);
    const rest = t.replace(/[(\[][^)\]]*[)\]]/g, " | ");
    for (const part of rest.split(/\s+[-–—]\s+|\s*[|•·:;,\/]\s*/)) parts.push(part);
    // A language requirement is not a place: "Java Developer with German",
    // "Software Engineer (French speaker)".
    const LANGUAGE = /\b(?:with|speaking|speaker|fluent|native|language|level|c1|c2|b2)\b/;
    return parts.filter((p) => p.trim() && !LANGUAGE.test(p)).flatMap((p) => placesIn(p));
  }

  // ==========================================================================
  // The description
  //
  // Only sentences that bind who may hold the job. A remote-from-anywhere
  // posting still mentions its Berlin office, its customers in the US and a
  // team across Europe, and none of that says where the person must live —
  // so none of it is read here. Each rule captures the place itself.
  // ==========================================================================

  const PLACE = "([a-z .'-]{2,40}(?:,\\s*[a-z .'-]{2,40}){0,3})";

  const ELIGIBILITY = [
    // "you must be based in Germany", "candidates need to be located in Poland",
    // "must reside in Spain", "applicants have to live in the Netherlands"
    new RegExp(String.raw`\b(?:must|need(?:s)? to|needs|have to|has to|should|required to)\s+(?:be\s+)?(?:physically\s+)?(?:based|located|situated|resident|residing|living|live|reside)\s+(?:in|within)\s+(?:the\s+)?${PLACE}`),
    // "open only to candidates based in France", "available to applicants in Italy"
    new RegExp(String.raw`\b(?:open|available|restricted|limited)\s+(?:only\s+)?(?:to|for)\s+(?:candidates|applicants|people|those|individuals|residents)\s+(?:who\s+(?:are|live|reside)\s+)?(?:based|located|living|residing|resident)?\s*(?:in|of|within)\s+(?:the\s+)?${PLACE}`),
    // "Germany-based candidates only", "UK based applicants only"
    new RegExp(String.raw`\b${PLACE}[- ]based\s+(?:candidates|applicants|employees|team members)\s+only\b`),
    // "we can only hire in Poland", "we are only able to employ within the UK"
    new RegExp(String.raw`\b(?:can|are)\s+only\s+(?:able\s+to\s+)?(?:hire|employ|onboard|contract)\s+(?:people\s+)?(?:in|within|from)\s+(?:the\s+)?${PLACE}`),
    // "you must have the right to work in Ireland", "legally authorised to work in Spain"
    new RegExp(String.raw`\b(?:must\s+(?:already\s+)?have|need)\s+the\s+(?:legal\s+)?right\s+to\s+work\s+in\s+(?:the\s+)?${PLACE}`),
    new RegExp(String.raw`\b(?:legally\s+)?(?:authori[sz]ed|eligible|entitled)\s+to\s+work\s+in\s+(?:the\s+)?${PLACE}`),
    // "remote within Germany", "this is a remote role within the Nordics",
    // "fully remote job in Poland", "a remote based role within the UK"
    new RegExp(String.raw`\bremote\s+(?:(?:role|position|job|opportunity|work|working|team|only|based)\s+){0,2}(?:with)?in\s+(?:the\s+)?${PLACE}`),
    // "residents of Portugal only"
    new RegExp(String.raw`\bresidents?\s+of\s+(?:the\s+)?${PLACE}\s+only\b`)
  ];

  // { places, text } for the first sentence that binds where the person must
  // live, with the words that bound it; null when nothing does.
  function eligibility(description) {
    const s = plain(description);
    if (!s) return null;
    for (const re of ELIGIBILITY) {
      const m = re.exec(s);
      if (!m) continue;
      const places = placesIn(m[1]);
      if (places.length) return { places, text: m[0].trim() };
    }
    return null;
  }

  // ==========================================================================
  // Where the posting says the job is
  //
  // Read only when the card names no place. Many boards print just "Remote",
  // and the posting then says "Location: Remote UK", "Remote (Poland)" or
  // "This role is based in London". Line breaks are kept, because a label's
  // value ends with its line.
  //
  // A labelled line ("Location:") is taken as it stands. An unlabelled phrase
  // ("Remote (…)", "Remote - …", "remote from …") counts only when it is
  // nearly all places, so "remote (with trips to Berlin)" says nothing.
  // ==========================================================================

  const lines = (s) =>
    String(s ?? "")
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^\S\n]+/g, " ");

  // Words a place phrase may carry besides its places.
  const FILLER = new Set([
    "remote", "remotely", "fully", "only", "based", "in", "within", "from", "across", "the", "or", "and",
    "of", "any", "country", "countries", "office", "hybrid", "time", "zone", "zones", "timezone", "timezones",
    "cet", "eet", "gmt", "utc", "preferred", "region", "location", "locations", "anywhere"
  ]);

  function nearlyAllPlaces(text) {
    let rest = plain(text);
    for (const place of PLACES) rest = rest.replace(new RegExp(place.re.source, "g"), " ");
    return rest.split(/[^a-z]+/).filter((w) => w && !FILLER.has(w)).length <= 1;
  }

  const LOCATION_LINES = [
    // "Location: Remote UK", "Job location - Warsaw, Poland", "Locație: București"
    { re: /(?:^|[^a-z])(?:job |work |office |role )?(?:locations?|locatie|locatia|locatii|oras)\s*(?::|-|–|—|\bis\b)\s*([^\n]{2,80})/, labelled: true },
    // "This role is based in London", "you will be based in Berlin"
    { re: /\b(?:role|position|job|you)\s+(?:is|will be|would be|are|'ll be)\s+(?:fully\s+remote\s+(?:and\s+)?)?based\s+(?:in|out of)\s+(?:our\s+)?(?:the\s+)?([a-z .'-]{2,40})/, labelled: true },
    // "Remote (Poland)", "Remote [EU]"
    { re: /\bremote\s*[([]\s*([^)\]\n]{2,60})[)\]]/, labelled: false },
    // "Remote - UK", "Remote, Germany", "Remote | Spain"; not "remote-first"
    { re: /\bremote(?:\s+-\s*|\s*[–—,|]\s*)([a-z .'/-]{2,40})(?=$|[\n.;,()|])/, labelled: false },
    // "Warsaw, Poland (Remote)", "· United Kingdom (Remote) ·"
    { re: /(?:^|[\n·|>•])\s*([^\n·|>•()]{2,50})\(\s*remote\s*\)/, labelled: false },
    // "remote from Portugal", "remote across Europe", "remote anywhere in the EU"
    { re: /\bremote\s+(?:from|across|throughout|anywhere in)\s+(?:the\s+)?([a-z .'-]{2,40})(?=$|[\n.;,()|])/, labelled: false }
  ];

  // { places, text } for the first statement of where the job is, cut at its
  // sentence; null when the posting makes none.
  function located(description) {
    const s = lines(description);
    if (!s.trim()) return null;
    for (const { re, labelled } of LOCATION_LINES) {
      for (const m of s.matchAll(new RegExp(re.source, "g"))) {
        const said = m[1].split(/\.\s|;|\n/)[0].trim();
        if (!labelled && !nearlyAllPlaces(said)) continue;
        const places = placesIn(said);
        if (places.length) return { places, text: m[0].replace(/\s+/g, " ").trim() };
      }
    }
    return null;
  }

  // ==========================================================================
  // The verdict (background.js)
  //
  // `country` is the profile's — blank switches the whole rule off, which is
  // what every profile does until one is set.
  //
  // `strict` is how much of a region counts. Off, a job is open to the
  // country when any place it names leaves the country in, the whole world
  // included: "Europe · Remote" and "Worldwide" are jobs a Romanian can take.
  // On, the job has to be in the country itself — "Romania", "Bucharest" —
  // or across a region the country is part of, short of the world: "Europe",
  // "EU", "EEA", "EMEA", "CEE". A job in another country is dropped either
  // way, and strict drops the worldwide ones too. Of the fifty cards one
  // FirstEngineer run returned, eleven survive either mode.
  //
  // A sentence in the posting that binds where the holder must live settles
  // it on its own: a card filed under "Europe" whose description says the
  // person must be based in Germany is a German job, whatever the card said.
  // Strict, such a sentence can still only rule a job out, never in on a
  // region alone: "authorised to work in the EU" is asked of Berlin jobs too,
  // so the card still has to speak for the place.
  //
  // Failing that, the places the card names decide, and one that speaks for
  // the country wins among them: "Romania, Bulgaria, Poland" and "Europe
  // (Poland preferred)" are kept, "Berlin, Germany" is not.
  //
  // A card that names no place leaves it to the posting's own statement of
  // where the job is ("Location: Remote UK"), read once the posting is open.
  // With none of that either, the job is left to the board's own search
  // (allowed: null), as workplace.js does with remote. Dropping every such
  // card would silence the Romanian boards, whose cards often carry none.
  // ==========================================================================

  // `place` is what to call the job's place in one word — the country a city
  // stands for ("Berlin" → Germany), or the region's own name. `matched` is
  // the word actually read, so a city filed under the wrong country shows.
  function decide(seen, want, strict) {
    const open = seen.find((s) => accepts(s, want, strict));
    const found = open || seen[0];
    return {
      allowed: Boolean(open),
      place: found.kind === "country" ? found.countries[0] : found.name,
      matched: found.name,
      kind: found.kind,
      via: found.via,
      text: found.text
    };
  }

  function verdict({ country = "", location = "", title = "", description = "", strict = false } = {}) {
    const want = String(country || "").trim();
    const only = Boolean(strict);
    const none = { allowed: null, country: want || null, strict: only, place: null, matched: null, kind: null, via: null, text: null };
    if (!want) return none;

    const bound = eligibility(description);
    if (bound) {
      const places = bound.places.map((p) => ({ ...p, via: "description", text: bound.text }));
      // Ruled out: nothing the posting binds the holder to leaves this
      // country in. True whichever mode this is.
      if (!places.some((p) => covers(p, want))) return { country: want, strict: only, ...decide(places, want, only) };
      // Not ruled out. Loose, that settles it. Strict, only a sentence that
      // names the country itself does; otherwise the card still has to.
      if (!only || places.some((p) => names(p, want))) return { country: want, strict: only, ...decide(places, want, false) };
    }

    const seen = [
      ...placesIn(location).map((p) => ({ ...p, via: "location", text: String(location).trim() })),
      ...titlePlaces(title).map((p) => ({ ...p, via: "title", text: p.name }))
    ];
    if (seen.length) return { country: want, strict: only, ...decide(seen, want, only) };

    const said = located(description);
    if (said) {
      const places = said.places.map((p) => ({ ...p, via: "description", text: said.text }));
      return { country: want, strict: only, ...decide(places, want, only) };
    }
    return none;
  }

  globalThis.BidbotCountry = {
    ANY,
    COUNTRIES,
    REGIONS,
    covers,
    names,
    placesIn,
    titlePlaces,
    eligibility,
    located,
    verdict
  };
})();
