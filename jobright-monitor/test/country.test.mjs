// Country only: the rules in country.js, on the places these boards actually
// print. The locations in "a real run's cards" below are the 50 cards one
// FirstEngineer EU run returned, exactly as they arrived.
import assert from "node:assert/strict";
import { test, done } from "./harness.mjs";
import "../country.js";

const Country = globalThis.BidbotCountry;
const RO = (fields) => Country.verdict({ country: "Romania", ...fields });

// ---- the location on a card --------------------------------------------------

await test("a card in the country is kept", () => {
  for (const location of ["Romania", "Bucharest, Romania", "Cluj-Napoca", "București, România", "Timisoara"]) {
    const v = RO({ location });
    assert.equal(v.allowed, true, location);
    assert.equal(v.via, "location");
  }
});

await test("a card in another country is dropped", () => {
  for (const location of ["Poland", "Berlin, Germany", "London, United Kingdom", "Paris, France", "Athens, Greece", "Lisbon, Portugal"]) {
    assert.equal(RO({ location }).allowed, false, location);
  }
});

await test("the verdict names the country a city stands for, and the word it read", () => {
  const v = RO({ location: "Berlin, Germany" });
  assert.equal(v.place, "Germany");
  assert.equal(v.matched, "germany");
  assert.equal(RO({ location: "Cologne" }).place, "Germany");
  assert.equal(RO({ location: "Cologne" }).matched, "cologne");
  assert.equal(RO({ location: "Nordics" }).place, "nordics");
});

await test("a region the country belongs to is kept", () => {
  for (const location of ["Europe", "European Union", "EU", "EMEA", "EEA", "Remote - Anywhere", "Worldwide", "CEE", "Eastern Europe", "Balkans"]) {
    assert.equal(RO({ location }).allowed, true, location);
  }
});

await test("a region the country is not in is dropped", () => {
  for (const location of ["Nordics", "DACH", "Benelux", "Baltics", "Scandinavia", "North America", "LATAM", "APAC", "Western Europe"]) {
    assert.equal(RO({ location }).allowed, false, location);
  }
});

await test("the country wins over the other places beside it", () => {
  assert.equal(RO({ location: "Europe (Poland preferred)" }).allowed, true);
  assert.equal(RO({ location: "Romania, Bulgaria, Poland" }).allowed, true);
  assert.equal(RO({ location: "Bucharest, Romania / Berlin, Germany" }).allowed, true);
});

await test("two other countries on one card are still a drop", () => {
  // A card the board itself got wrong — both places are read, neither is ours.
  assert.equal(RO({ location: "Tallinn, Spain" }).allowed, false);
  assert.equal(RO({ location: "Usa, Czechia" }).allowed, false);
});

await test("a card that names no place is left alone", () => {
  for (const location of ["", "Remote", "Hybrid", "unknown", "Full-time"]) {
    assert.equal(RO({ location }).allowed, null, JSON.stringify(location));
  }
});

await test("no country set switches the whole rule off", () => {
  assert.equal(Country.verdict({ location: "Berlin, Germany" }).allowed, null);
  assert.equal(Country.verdict({ country: "", location: "Berlin, Germany" }).allowed, null);
});

await test("the rule works for a country other than Romania", () => {
  const v = (country, location) => Country.verdict({ country, location }).allowed;
  assert.equal(v("Germany", "Berlin, Germany"), true);
  assert.equal(v("Germany", "DACH"), true);
  assert.equal(v("Germany", "Bucharest, Romania"), false);
  assert.equal(v("United States", "New York"), true);
  assert.equal(v("United States", "Europe"), false);
});

// ---- a place a title sets off ------------------------------------------------

await test("a place the title sets off is read", () => {
  assert.equal(RO({ title: "Senior Software Engineer, Applied AI (Remote from Poland)" }).allowed, false);
  assert.equal(RO({ title: "Senior Backend Engineer – Germany" }).allowed, false);
  assert.equal(RO({ title: "Senior Full Stack Engineer (Remote, Romania)" }).allowed, true);
  assert.equal(RO({ title: "Senior Software Engineer (Node/Vue/TypeScript) - Remote Europe" }).allowed, true);
});

await test("a language in the title is not a place", () => {
  for (const title of [
    "Java / JEE Software Engineer with German",
    "Software Engineer (French speaker)",
    "Backend Engineer - English C1"
  ]) {
    assert.equal(RO({ title }).allowed, null, title);
  }
});

await test("a word inside another word is not a place", () => {
  // "us" in Austria, "ro" in Rome, "eu" in Europe's own name handled above.
  assert.deepEqual(Country.placesIn("curious about aureus"), []);
  assert.deepEqual(Country.placesIn("a serious engineer"), []);
});

// ---- what the posting itself says --------------------------------------------

await test("a sentence that binds where the holder lives is read", () => {
  const cases = [
    "You must be based in Germany to be considered for this role.",
    "Candidates need to be located in Poland.",
    "This role is open only to candidates residing in Portugal.",
    "We can only hire in the Netherlands at this time.",
    "You must have the right to work in Ireland.",
    "This is a remote role within the Nordics.",
    "Residents of Spain only."
  ];
  for (const description of cases) {
    const v = RO({ location: "Europe", description });
    assert.equal(v.allowed, false, description);
    assert.equal(v.via, "description", description);
  }
});

await test("a posting that binds the holder to this country is kept", () => {
  assert.equal(RO({ location: "Europe", description: "You must be based in Romania." }).allowed, true);
  assert.equal(RO({ location: "Europe", description: "You must be legally authorised to work in the EU." }).allowed, true);
});

await test("a posting that only mentions other places is left alone", () => {
  const cases = [
    "Our headquarters are in Berlin and we serve customers across the United States.",
    "You will join a distributed team with colleagues in Poland, Spain and Brazil.",
    "Occasional travel to our Paris office, once or twice a year.",
    "We were founded in London in 2019 and now work fully remotely."
  ];
  for (const description of cases) {
    assert.equal(RO({ location: "Europe", description }).allowed, true, description);
    assert.equal(RO({ description }).allowed, null, description);
  }
});

// ---- strict: the country, or a region it is part of short of the world --------

const ONLY = (fields) => Country.verdict({ country: "Romania", strict: true, ...fields });

await test("strict keeps a card that names the country", () => {
  for (const location of ["Romania", "Bucharest, Romania", "Cluj-Napoca", "Timisoara, Romania"]) {
    assert.equal(ONLY({ location }).allowed, true, location);
  }
  assert.equal(ONLY({ location: "Romania, Bulgaria, Poland" }).allowed, true);
});

await test("strict keeps Europe and the EU, the regions the country is part of", () => {
  for (const location of ["Europe", "European Union", "EU", "EEA", "EMEA", "CEE", "Eastern Europe", "Balkans", "Remote - Europe"]) {
    assert.equal(ONLY({ location }).allowed, true, location);
  }
  assert.equal(ONLY({ location: "Europe (Poland preferred)" }).allowed, true);
  assert.equal(ONLY({ location: "Germany, Europe" }).allowed, true);
});

await test("strict drops the whole world, and regions the country is not in", () => {
  for (const location of ["Anywhere", "Worldwide", "Global"]) {
    assert.equal(ONLY({ location }).allowed, false, location);
    assert.equal(RO({ location }).allowed, true, `${location} is kept without strict`);
  }
  for (const location of ["DACH", "Nordics", "Western Europe", "Benelux", "UK", "North America"]) {
    assert.equal(ONLY({ location }).allowed, false, location);
  }
  // A worldwide card that also says Europe is open across Europe.
  assert.equal(ONLY({ location: "Worldwide, Europe" }).allowed, true);
});

await test("strict drops another country, as before", () => {
  for (const location of ["Poland", "Berlin, Germany", "London, United Kingdom"]) {
    assert.equal(ONLY({ location }).allowed, false, location);
  }
});

await test("strict still leaves a card that names no place alone", () => {
  // The Romanian boards often print none; dropping them all would silence those boards.
  for (const location of ["", "Remote", "Full-time"]) {
    assert.equal(ONLY({ location }).allowed, null, JSON.stringify(location));
  }
});

await test("strict: a region in the description rules a job out but never in", () => {
  // Ruled out either way: the posting binds the holder somewhere else.
  assert.equal(ONLY({ location: "Europe", description: "You must be based in Germany." }).allowed, false);
  // EU work authorisation is asked of jobs in every EU country: the sentence
  // does not rule Romania out, so the card still speaks.
  const EU_PERMIT = "You must be legally authorised to work in the EU.";
  assert.equal(ONLY({ location: "Bucharest, Romania", description: EU_PERMIT }).allowed, true);
  assert.equal(ONLY({ location: "Europe", description: EU_PERMIT }).allowed, true);
  assert.equal(ONLY({ location: "Berlin, Germany", description: EU_PERMIT }).allowed, false);
  // A sentence that names the country itself is enough.
  assert.equal(ONLY({ location: "Germany", description: "You must be based in Romania." }).allowed, true);
});

// ---- the posting's own statement of where the job is --------------------------

await test("a card with no place is judged by the posting's location line", () => {
  // Statements taken from saved postings.
  const dropped = [
    "Senior Software Engineer\nLocation: UK (remote)\nAbout us",
    "Future Publishing · Cardiff, United Kingdom (Remote) · Full-time",
    "Uni Systems · Warsaw, Poland (Remote) · Full-time",
    "Location: Portugal | 100% remote | no travel required",
    "This is a remote based role within the UK.",
    "We are hiring. Remote - Germany.",
    "Remote (Poland)"
  ];
  for (const description of dropped) {
    for (const strict of [false, true]) {
      const v = Country.verdict({ country: "Romania", strict, location: "Remote", description });
      assert.equal(v.allowed, false, `${JSON.stringify(description)} strict=${strict}`);
      assert.equal(v.via, "description");
    }
  }
  const kept = [
    "Location: Remote (Europe)\nWhat makes us unique",
    "Covergo · Romania (Remote) · Full-time",
    "Locație: București",
    "Location: fully remote, EU timezone (CET ±2h)",
    "This role is based in Cluj-Napoca."
  ];
  for (const description of kept) {
    assert.equal(ONLY({ location: "Remote", description }).allowed, true, JSON.stringify(description));
  }
});

await test("only a phrase that is nearly all places counts, and the card comes first", () => {
  const none = [
    "We are a remote-first global company.",
    "Fully remote (with quarterly trips to our Berlin office).",
    "Headquartered in Berlin, Germany, we serve customers worldwide.",
    "Remote, but you will meet the team in London twice a year."
  ];
  for (const description of none) {
    assert.equal(ONLY({ location: "Remote", description }).allowed, null, JSON.stringify(description));
  }
  // The card's own place wins over the posting's location line.
  assert.equal(ONLY({ location: "Europe", description: "Location: Warsaw, Poland" }).allowed, true);
  // Read only once the posting is open: the card alone says nothing.
  assert.equal(ONLY({ location: "Remote" }).allowed, null);
});

await test("strict is off unless asked for", () => {
  assert.equal(Country.verdict({ country: "Romania", location: "Europe" }).allowed, true);
  assert.equal(Country.verdict({ country: "Romania", location: "Europe", strict: false }).allowed, true);
});

// ---- a real run's cards ------------------------------------------------------

// Every location one FirstEngineer run printed, with how many cards carried
// it. Eleven of the fifty are open to a candidate in Bucharest.
const RUN = [
  ["Athens, Greece", 3], ["Germany", 4], ["Spain", 2], ["London, United Kingdom", 7],
  ["Tallinn, Spain", 1], ["Poland", 5], ["Europe", 10], ["Portugal", 2],
  ["United Kingdom", 3], ["Italy", 1], ["Paris, France", 3], ["Lisbon, Portugal", 1],
  ["Usa, Czechia", 1], ["Bulgaria", 1], ["Cologne, Germany", 1], ["Barcelona, Spain", 1],
  ["Cyprus", 1], ["Berlin, Germany", 1], ["Romania", 1], ["Malta", 1]
];

const tally = (verdict) => {
  const out = { kept: 0, dropped: 0, unknown: 0 };
  for (const [location, n] of RUN) {
    const { allowed } = verdict({ location });
    if (allowed === true) out.kept += n;
    else if (allowed === false) out.dropped += n;
    else out.unknown += n;
  }
  return out;
};

await test("a real run's 50 cards come to 11 kept and 39 dropped", () => {
  assert.deepEqual(tally(RO), { kept: 11, dropped: 39, unknown: 0 });
});

await test("strict, the same 50 cards come to the same 11 kept: Romania and Europe", () => {
  assert.deepEqual(tally(ONLY), { kept: 11, dropped: 39, unknown: 0 });
});

done();
