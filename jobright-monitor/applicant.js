// What a profile applies with: the applicant's details, the answers the person
// has given to questions forms ask, and how applying may go.
//
// Pure: the worker imports it, and so do the tests. Everything here is kept
// in chrome.storage.local with the profile. It goes to the application form
// being filled and, inside that application's receipt, to the local backend —
// never to OpenAI, and never to the Google Sheet sync.

// The diversity answer every profile starts with. Matched to the form's own
// nearest wording ("Decline to self-identify", "I don't wish to answer").
export const DECLINE = "Prefer not to say";

// The details, as the panel's fields hold them: all text. Per-country values
// and languages are one "name: value" per line.
export const DETAIL_DEFAULTS = {
  apFirstName: "",
  apMiddleName: "",
  apLastName: "",
  apEmail: "",
  // "+40" — the dial code a country picker is set to; the number without it.
  apPhoneCode: "",
  apPhone: "",
  apStreet: "",
  apCity: "",
  apPostcode: "",
  apState: "",
  apCountry: "",
  apLinkedIn: "",
  apGitHub: "",
  apPortfolio: "",
  // "EU: yes" / "US: no", one country or region per line.
  apWorkAuth: "",
  // "US: yes" — needs sponsorship there.
  apSponsorship: "",
  apNoticePeriod: "",
  apEarliestStart: "",
  apSalary: "",
  apSalaryCurrency: "",
  // "", "yes" or "no".
  apRelocation: "",
  // "", "remote", "hybrid" or "onsite".
  apWorkMode: "",
  // "English: C1", one language per line.
  apLanguages: "",
  apGender: DECLINE,
  apEthnicity: DECLINE,
  apVeteran: DECLINE,
  apDisability: DECLINE
};

export const DETAIL_FIELDS = Object.keys(DETAIL_DEFAULTS);

// Questions the person has answered, as the panel shows them:
//
//   Q: How did you hear about us?
//   A: Job board
//
// one block per question, a blank line between blocks.
export const ANSWER_DEFAULTS = { storedAnswers: "" };

export const PREFERENCE_DEFAULTS = {
  // The consent needed to process the application is always given; these two
  // are not, unless the person allows them.
  consentMarketing: false,
  consentTalentPool: false,
  // "I certify the information in this application is true." Off: a form
  // that requires it goes to Needs you until the person turns this on.
  attestation: false,
  // Open questions ("Why do you want to join us?") answered by ChatGPT from
  // the job and the resumes, marked as generated in the receipt.
  generatedAnswers: true,
  // { host: "automatic" | "supervised" | "assist" }, set in the Job bid pane
  // and by the breaker. A host not listed takes its default.
  siteModes: {},
  // The four seed questions are asked once per profile.
  applySeeded: false
};

export const APPLY_DEFAULTS = { ...DETAIL_DEFAULTS, ...ANSWER_DEFAULTS, ...PREFERENCE_DEFAULTS };
export const APPLY_FIELDS = Object.keys(APPLY_DEFAULTS);
export const MODES = ["automatic", "supervised", "assist"];

// Asked once, so the first forms are not all Needs you (design, Open
// Questions). Two land in the details, one as a stored answer.
export const SEED_QUESTIONS = {
  heard: "How did you hear about this job?",
  relocation: "Are you willing to relocate?",
  workMode: "How do you prefer to work: remote, hybrid or on site?",
  earliestStart: "When could you start?"
};

const YES_NO = /^(yes|no)$/i;
const WORK_MODES = ["", "remote", "hybrid", "onsite"];

// ---------------------------------------------------------------------------
// Question text
// ---------------------------------------------------------------------------

// Words that change nothing about what is asked, dropped before two questions
// are compared: "Please tell us your notice period" is "tell us notice period".
const FILLER = new Set([
  "please", "kindly", "your", "you", "the", "a", "an", "required", "optional",
  "va", "rugam", "dvs", "dumneavoastra", "te", "rog", "obligatoriu", "optional"
]);

// Lower case, accents and punctuation gone, filler words dropped: the key a
// question is stored and looked up under.
export function normalizeQuestion(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .split(" ")
    .filter((w) => w && !FILLER.has(w))
    .join(" ");
}

// ---------------------------------------------------------------------------
// "name: value" lines
// ---------------------------------------------------------------------------

// { map: { name: value }, errors } — names as written; look them up with
// pairValue, which ignores case.
export function parsePairs(text, what, valueOk = null, valueHint = "") {
  const map = {};
  const errors = [];
  String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .forEach((line, i) => {
      if (!line) return;
      const m = line.match(/^([^:]+):\s*(.+)$/);
      if (!m) {
        errors.push(`${what} line ${i + 1} "${line.slice(0, 40)}" is not "name: value"`);
        return;
      }
      const name = m[1].trim();
      const value = m[2].trim();
      if (valueOk && !valueOk.test(value)) {
        errors.push(`${what} for ${name} is "${value}", ${valueHint}`);
        return;
      }
      map[name] = value;
    });
  return { map, errors };
}

export function pairValue(map, name) {
  const want = String(name ?? "").trim().toLowerCase();
  const hit = Object.keys(map || {}).find((k) => k.toLowerCase() === want);
  return hit === undefined ? null : map[hit];
}

// ---------------------------------------------------------------------------
// Stored answers
// ---------------------------------------------------------------------------

// [{ question, answer, key }] in the order written, and what could not be
// read. A later block with the same question replaces an earlier one.
export function parseAnswers(text) {
  const answers = [];
  const errors = [];
  let current = null;
  let part = null;
  let block = 0;

  const close = () => {
    if (!current) return;
    current.question = current.question.trim();
    current.answer = current.answer.trim();
    if (!current.question) errors.push(`stored answer ${block} has no question after "Q:"`);
    else if (part !== "answer" || !current.answer) errors.push(`stored answer ${block} ("${current.question.slice(0, 40)}") has no "A:" line`);
    else {
      current.key = normalizeQuestion(current.question);
      const same = answers.findIndex((a) => a.key === current.key);
      if (same >= 0) answers.splice(same, 1);
      answers.push(current);
    }
    current = null;
    part = null;
  };

  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, "");
    const q = line.match(/^\s*Q:\s?(.*)$/i);
    const a = line.match(/^\s*A:\s?(.*)$/i);
    if (q) {
      close();
      block++;
      current = { question: q[1], answer: "" };
      part = "question";
    } else if (a && current && part === "question") {
      current.answer = a[1];
      part = "answer";
    } else if (!line.trim()) {
      if (part === "answer") current.answer += "\n";
    } else if (!current) {
      errors.push(`"${line.trim().slice(0, 40)}" is outside a Q:/A: block`);
    } else {
      current[part] += `${part === "question" ? " " : "\n"}${line.trim()}`;
    }
  }
  close();
  return { answers, errors };
}

const answerBlock = ({ question, answer }) => `Q: ${question}\nA: ${answer}`;

export const formatAnswers = (answers) => answers.map(answerBlock).join("\n\n");

// The stored-answers text with this answer in it: replacing the answer to the
// same question, or added at the end.
export function addAnswer(text, question, answer) {
  question = String(question ?? "").replace(/\s+/g, " ").trim();
  answer = String(answer ?? "").trim();
  if (!question || !answer) throw new Error("a stored answer needs a question and an answer");
  const { answers } = parseAnswers(text);
  const key = normalizeQuestion(question);
  const at = answers.findIndex((a) => a.key === key);
  if (at >= 0) answers[at] = { question, answer, key };
  else answers.push({ question, answer, key });
  return formatAnswers(answers);
}

export function storedAnswer(profile, question) {
  const key = normalizeQuestion(question);
  if (!key) return null;
  return parseAnswers(profile?.storedAnswers).answers.find((a) => a.key === key) || null;
}

// ---------------------------------------------------------------------------
// The profile's details, read
// ---------------------------------------------------------------------------

const clean = (v) => String(v ?? "").trim();

// Everything the answer engine and the receipt read, from a profile.
export function detailsOf(profile = {}) {
  const p = { ...APPLY_DEFAULTS, ...profile };
  const first = clean(p.apFirstName);
  const middle = clean(p.apMiddleName);
  const last = clean(p.apLastName);
  const code = clean(p.apPhoneCode).replace(/^00/, "+");
  const number = clean(p.apPhone);
  const languages = Object.entries(parsePairs(p.apLanguages, "languages").map).map(([language, level]) => ({ language, level }));
  const address = {
    street: clean(p.apStreet),
    city: clean(p.apCity),
    postcode: clean(p.apPostcode),
    state: clean(p.apState),
    country: clean(p.apCountry)
  };
  return {
    name: { first, middle, last, full: [first, middle, last].filter(Boolean).join(" ") },
    email: clean(p.apEmail),
    phone: { code, number, full: [code, number].filter(Boolean).join(" ") },
    address: { ...address, line: [address.street, address.city, address.postcode, address.state, address.country].filter(Boolean).join(", ") },
    links: { linkedin: clean(p.apLinkedIn), github: clean(p.apGitHub), portfolio: clean(p.apPortfolio) },
    workAuth: parsePairs(p.apWorkAuth, "work authorisation").map,
    sponsorship: parsePairs(p.apSponsorship, "sponsorship").map,
    noticePeriod: clean(p.apNoticePeriod),
    earliestStart: clean(p.apEarliestStart),
    salary: { amount: clean(p.apSalary), currency: clean(p.apSalaryCurrency) },
    relocation: clean(p.apRelocation).toLowerCase(),
    workMode: clean(p.apWorkMode).toLowerCase(),
    languages,
    diversity: {
      gender: clean(p.apGender) || DECLINE,
      ethnicity: clean(p.apEthnicity) || DECLINE,
      veteran: clean(p.apVeteran) || DECLINE,
      disability: clean(p.apDisability) || DECLINE
    }
  };
}

export const preferencesOf = (profile = {}) => {
  const p = { ...PREFERENCE_DEFAULTS, ...profile };
  return {
    consentMarketing: !!p.consentMarketing,
    consentTalentPool: !!p.consentTalentPool,
    attestation: !!p.attestation,
    generatedAnswers: p.generatedAnswers !== false,
    siteModes: { ...(p.siteModes || {}) }
  };
};

// Every value a profile holds that is the applicant's own — details and
// stored answers — for checking that none of it leaves where it should not.
// The defaults ("Prefer not to say"), bare yes/no, and values that are no
// one's in particular (a dial code, a country, a currency) are left out.
const GENERIC_FIELDS = new Set(["apPhoneCode", "apCountry", "apSalaryCurrency", "apRelocation", "apWorkMode"]);

export function privateValues(profile = {}) {
  const values = new Set();
  for (const f of DETAIL_FIELDS) {
    if (GENERIC_FIELDS.has(f)) continue;
    if (f === "apWorkAuth" || f === "apSponsorship" || f === "apLanguages") continue;
    const v = clean(profile[f]);
    if (v && v !== DECLINE) values.add(v);
  }
  for (const f of ["apWorkAuth", "apSponsorship", "apLanguages"]) {
    if (clean(profile[f])) values.add(clean(profile[f]));
  }
  for (const a of parseAnswers(profile.storedAnswers).answers) {
    values.add(a.question);
    values.add(a.answer);
  }
  return [...values].filter((v) => v.length >= 3 && !YES_NO.test(v));
}

// ---------------------------------------------------------------------------
// Checking what is saved
// ---------------------------------------------------------------------------

// What cannot be read, refused at Save rather than found out on a form.
export function validate(profile = {}) {
  const p = { ...APPLY_DEFAULTS, ...profile };
  const errors = [];
  const email = clean(p.apEmail);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push(`email "${email}" is not an address`);
  const code = clean(p.apPhoneCode);
  if (code && !/^(\+|00)\d{1,4}$/.test(code)) errors.push(`phone code "${code}" is not a dial code like +40`);
  errors.push(...parsePairs(p.apWorkAuth, "work authorisation", YES_NO, "expected yes or no").errors);
  errors.push(...parsePairs(p.apSponsorship, "sponsorship", YES_NO, "expected yes or no").errors);
  errors.push(...parsePairs(p.apLanguages, "languages").errors);
  const relocation = clean(p.apRelocation).toLowerCase();
  if (relocation && !YES_NO.test(relocation)) errors.push(`relocation is "${relocation}", expected yes or no`);
  if (!WORK_MODES.includes(clean(p.apWorkMode).toLowerCase())) errors.push(`work mode is "${p.apWorkMode}", expected remote, hybrid or onsite`);
  errors.push(...parseAnswers(p.storedAnswers).errors);
  for (const [host, mode] of Object.entries(p.siteModes || {})) {
    if (!MODES.includes(mode)) errors.push(`mode for ${host} is "${mode}", expected ${MODES.join(", ")}`);
  }
  return errors;
}

// The profile patch for the seed answers: relocation, work mode and start in
// the details, "how did you hear" as a stored answer. Blank answers are left
// out, and the questions are not asked again either way.
export function seedPatch(profile, { heard, relocation, workMode, earliestStart } = {}) {
  const patch = { applySeeded: true };
  if (clean(relocation)) patch.apRelocation = clean(relocation).toLowerCase();
  if (clean(workMode)) patch.apWorkMode = clean(workMode).toLowerCase();
  if (clean(earliestStart)) patch.apEarliestStart = clean(earliestStart);
  if (clean(heard)) patch.storedAnswers = addAnswer(profile?.storedAnswers, SEED_QUESTIONS.heard, heard);
  return patch;
}
