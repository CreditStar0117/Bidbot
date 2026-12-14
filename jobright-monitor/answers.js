// The answer engine: which intent a form's question is, and the answer to it
// from the applicant's details, stored answers, the master resume, the form's
// own options, or — for an open question only — a generated text.
//
// Pure: the worker imports it, and so do the tests. It never reads the page;
// content-apply-kit.js reads the form and sets what is decided here.

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

// Which of the record's files a file input takes: the PDF, the Word copy when
// the input's `accept` excludes PDF, or null when it takes neither (Needs you).
export function pickFile(accept) {
  const list = String(accept || "")
    .toLowerCase()
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!list.length) return "pdf";
  const takes = (ext, mime) => list.some((a) => a === `.${ext}` || a === mime || a === `${mime.split("/")[0]}/*` || a === "*/*" || a === "*");
  if (takes("pdf", "application/pdf")) return "pdf";
  if (takes("docx", DOCX_MIME)) return "docx";
  return null;
}

import { normalizeQuestion, pairValue, DECLINE } from "./applicant.js";

// ---------------------------------------------------------------------------
// The question bank (task 9.1)
//
// Each intent has patterns in English and Romanian, tried against the
// question after normalizeQuestion (lower case, no accents or punctuation, no
// filler words). The order matters: consents and attestations come first —
// they mention data, email and terms — then the protected questions, then the
// rest. More languages are added here.
// ---------------------------------------------------------------------------

// Eligibility, legal and diversity questions: answered only from the
// applicant's details or stored answers, never derived, guessed or generated.
export const PROTECTED = new Set([
  "work_auth", "sponsorship", "criminal", "non_compete", "age", "gender",
  "ethnicity", "veteran", "disability", "clearance", "pronouns"
]);

const BANK = [
  ["consent_marketing", /\b(marketing|newsletter|promotional|job alerts?|news and updates|communicari comerciale|oferte comerciale)\b/],
  ["consent_talent_pool", /\b(talent (pool|community|network)|future (job )?(opportunities|positions|roles|vacancies|openings)|keep (my|me|data|information|application|cv|resume)\b.*\b(file|future)|other (positions|roles|opportunities)|baza de date (de )?candidati|oportunitati viitoare|alte (posturi|pozitii))\b/],
  ["attestation", /\b(certify|attest|declare|confirm|affirm)\b.*\b(true|accurate|correct|complete|truthful)\b|\b(information|answers)\b.*\b(true|accurate)\b.*\b(complete|best of)\b|declar pe propria raspundere|informatiile (furnizate )?sunt (corecte|reale)/],
  ["consent_processing", /\b(consent|agree|accept|acknowledge|read)\b.*\b(processing|privacy|personal data|data protection|gdpr|terms|policy|notice)\b|\b(privacy (policy|notice)|data protection)\b|\b(prelucrar(ea|ii)|procesar(ea|ii)) (datelor|date)|sunt de acord|accept (termenii|politica)|confidentialitate/],

  ["clearance", /\b(security|government|secret) clearance\b|\bclearance level\b|\bactive clearance\b/],
  ["work_auth", /\b(authori[sz]ed|authorisation|authorization|eligible|eligibility|right|legally (able|allowed|permitted|entitled)|entitled|permitted|allowed) to (work|be employed)\b|\bwork (authori[sz]ation|permit|eligibility|rights?)\b|\b(drept(ul)? de munca|permis de munca|autorizat(a)? sa lucr(ez|ati)|aveti drept de munca)\b|\bcitizen(ship)?\b|\bcetatenie\b|\bresidence permit\b/],
  ["sponsorship", /\bsponsor(ship|ed)?\b|\bvisa\b|\bviza\b|\b(h ?1 ?b|work visa|immigration (support|status))\b/],
  ["criminal", /\b(criminal|convicted|conviction|felony|misdemeanou?r|offen[cs]e)\b|\bcazier\b|\bcondamnat\b/],
  ["non_compete", /\bnon ?(compete|competition|solicitation|solicit)\b|\brestrictive covenant\b|\bclauza de neconcurenta\b/],
  ["age", /\b(at least|over|older than|under) (18|16|21)\b|\b18 years\b|\bdate of birth\b|\bbirth ?(date|day)\b|\bhow old\b|^age$|\byour age\b|\bvarsta\b|\bdata nasterii\b|\bsunteti major\b/],
  ["pronouns", /\bpronouns?\b|\bpronume preferat\b/],
  ["gender", /\bgender\b|^sex$|\bsex\b|\bgen(ul)?\b(?! de)|\bsexul\b/],
  ["ethnicity", /\b(race|racial|ethnicity|ethnic|hispanic|latin[oax]|heritage)\b|\betni(e|a|c)\b/],
  ["veteran", /\bveteran\b|\b(armed forces|military service|protected veteran)\b/],
  ["disability", /\bdisabilit(y|ies)\b|\bhandicap\b|\bdizabilit(ate|ati)\b/],

  ["email_confirm", /\b(confirm|re ?enter|repeat|retype|verify)\b.*\be ?mail\b|\bconfirma(re|ti)? (adresa de )?e ?mail\b/],
  ["email", /\be ?mail\b|\badresa (de )?e ?mail\b/],
  ["phone_code", /\b(country|dial(ing)?|phone) (code|prefix)\b|\bprefix(ul)? (tara|telefon)\b/],
  ["phone", /\b(phone|mobile|telephone|cell(ular)?|contact number)\b|\btelefon\b|\bnumar de (telefon|mobil)\b/],
  ["linkedin", /\blinked ?in\b/],
  ["github", /\bgit ?hub\b|\bgit ?lab\b/],
  ["portfolio", /\b(portfolio|personal (web ?)?site|website|blog|web page)\b|\bsite (personal|web)\b/],
  ["full_name", /\bfull ?name\b|^name$|^(legal|candidate|applicant) name$|\bnume (si|complet) ?(prenume)?\b|^nume prenume$/],
  ["preferred_name", /\b(preferred|nick) ?(first )?name\b|\bnume preferat\b/],
  ["middle_name", /\bmiddle (name|initial)\b/],
  ["first_name", /\b(first|given|fore) ?names?\b|^prenume$|\bprenume(le)?\b/],
  ["last_name", /\b(last|family|sur) ?names?\b|\bsurname\b|\bnume (de familie)\b|^nume$/],

  ["notice_period", /\bnotice (period)?\b|\bpreaviz\b/],
  ["earliest_start", /\b(start(ing)? date|earliest start|when (can|could|would) (you )?start|available (to start|from|starting)|availability (date|to start)|date (of )?availability|data (de )?(incepere|inceput|disponibilitate)|cand (ati putea|puteti|poti) incepe)\b/],
  ["salary", /\b(salary|compensation|remuneration|pay|rate|wage)\b.*\b(expect|expectation|requirement|desired|expected|range|current)\b|\b(expected|desired|current) (salary|compensation|pay|rate|gross)\b|\bsalar(iu|iul)?\b|\bpretentii salariale\b|\bsalary\b/],
  ["relocation", /\breloca(te|tion|ting)\b|\brelocare\b|\b(mutare|relocare) in\b/],
  ["work_mode", /\b(remote(ly)?|hybrid|on ?site|in (the )?office|work (arrangement|model|setting|style|location preference|from home)|telemunca|la distanta|hibrid)\b/],

  ["years_skill", /\byears?\b.*\b(experience )?(with|in|of using|using|working with)\b (.+)$|\bani de experienta (cu|in) (.+)$/],
  ["years_experience", /\byears? of (professional |relevant |total |industry |work |overall )?experience\b|\bhow many years\b|\bani de experienta\b|\bexperienta (profesionala|totala)\b|\bexperience \(?years\)?\b/],
  ["language_level", /\b(english|romanian|german|french|spanish|italian|dutch|hungarian|polish|portuguese|engleza|romana|germana|franceza|spaniola|italiana)\b.*\b(level|proficiency|fluency|skills?|nivel|cunostinte)\b|\b(level|proficiency|fluency|nivel(ul)?) (of |de )?(english|romanian|german|french|spanish|engleza|germana|franceza)\b|^(english|german|french|engleza|germana)$|\b(speak|fluent in|vorbiti)\b/],

  ["current_title", /\bcurrent (job )?(title|position|role|designation)\b|\b(functia|pozitia|postul) (actual|actuala)\b/],
  ["current_company", /\bcurrent (employer|company|organi[sz]ation)\b|\b(angajator(ul)?|compania) actual(a)?\b/],
  ["degree", /\b(highest )?(degree|qualification|level of education|education level|educational attainment)\b|\b(nivel(ul)? de )?(studii|educatie)\b/],
  ["school", /\b(school|university|college|institution|alma mater)\b|\buniversitat(e|ea)\b|\bfacultat(e|ea)\b/],
  ["graduation_year", /\bgraduat(ion|ed)\b.*\b(year|date|when)\b|\b(year|date) of graduation\b|\ban(ul)? (absolvirii|de absolvire)\b/],
  ["field_of_study", /\b(field|area|major|discipline) of study\b|\bmajor\b|\bspeciali[sz]are\b|\bdomeniu(l)? de studiu\b/],

  ["heard_about", /\bhow did (you )?(hear|find|learn|come across)\b|\bhow (you )?(heard|found|learned|came across)\b|\bwhere did (you )?(hear|find|see)\b|(?<!\bopen )\b(source|referral source|how found)\b|\bcum (ai|ati) aflat\b|\bunde (ai|ati) (aflat|gasit|vazut)\b/],
  ["referral", /\b(were|was) (you )?referred\b|\breferr(al|ed by|er)\b|\b(employee|internal) referral\b|\brecomandat de\b/],
  ["previously_employed", /\b(previously|ever|before) (been )?(worked|employed)\b.*\b(for|at|by|with)\b|\b(former|ex) employee\b|\bat lucrat (anterior|inainte)\b/],

  ["cover_letter", /\bcover ?letter\b|\bmotivation(al)? (letter|statement)\b|\bletter of motivation\b|\bscrisoare (de intentie|de motivare)\b/],
  ["resume", /\b(resume|cv|curriculum( vitae)?|resume ?cv)\b/],
  ["why_company", /\bwhy (do (you )?want|are (you )?(interested|applying)|would (you )?like|this (company|role|position|job)|us|join|apply|work (here|for|at)|should we|are (you )?(a )?(good|great|strong) fit)\b|\bwhat (interests|excites|attracts|motivates|draws)\b|\bde ce (vrei|doriti|ati dori|vreti|aplic|ai aplicat|v ati)\b|\bmotiva(tia|tie)\b/],
  ["additional_info", /\b(additional|other|further) (information|comments|details|notes)\b|\banything else\b|^(comments?|notes?|message)$|\binformatii (suplimentare|aditionale)\b|\bmesaj\b/],

  ["city", /^(current )?(city|town)$|\b(city|town) (of residence|where (you )?live)\b|^(oras|localitate|orasul|localitatea)$/],
  ["location", /\b(current )?location\b|\bwhere (are|do) (you )?(based|located|live|reside)\b|\b(locatie|locatia|unde locuiti)\b|\bcity\b|\boras\b/],
  ["country", /\bcountry\b|^(tara|tara de resedinta)$|\btara\b/],
  ["postcode", /\b(zip|postal|post) ?code\b|\bpostcode\b|\bcod postal\b/],
  ["state", /\b(state|province|county|region)\b|\bjudet(ul)?\b/],
  ["address", /\b(street|home|postal|mailing)? ?address\b|\badresa\b|\bstrada\b/]
];

const REGIONS = [
  ["EU", /\b(eu|european union|eea|e u|europe|european|uniunea europeana|ue|schengen)\b/],
  ["UK", /\b(uk|united kingdom|great britain|britain|england)\b/],
  ["US", /\b(us|usa|u s|united states|america|american)\b/],
  ["Canada", /\bcanada\b/],
  ["Switzerland", /\b(switzerland|swiss|elvetia)\b/]
];

export const EU_COUNTRIES = [
  "Austria", "Belgium", "Bulgaria", "Croatia", "Cyprus", "Czechia", "Czech Republic", "Denmark", "Estonia", "Finland",
  "France", "Germany", "Greece", "Hungary", "Ireland", "Italy", "Latvia", "Lithuania", "Luxembourg", "Malta",
  "Netherlands", "Poland", "Portugal", "Romania", "Slovakia", "Slovenia", "Spain", "Sweden"
];

// What the question is: { intent, region?, skill?, language?, protected } or null.
export function intentOf(question) {
  const q = normalizeQuestion(question);
  if (!q) return null;
  for (const [intent, re] of BANK) {
    const m = q.match(re);
    if (!m) continue;
    const out = { intent, protected: PROTECTED.has(intent) };
    if (intent === "work_auth" || intent === "sponsorship") {
      out.region = REGIONS.find(([, r]) => r.test(q))?.[0] || EU_COUNTRIES.find((c) => q.includes(normalizeQuestion(c))) || null;
    }
    if (intent === "years_skill") {
      const skill = skillKey(m[3] || m[5] || "");
      if (!skill || GENERIC_FIELDS.test(skill)) {
        return { intent: "years_experience", protected: false };
      }
      out.skill = skill;
    }
    if (intent === "language_level") {
      const lang = q.match(/\b(english|romanian|german|french|spanish|italian|dutch|hungarian|polish|portuguese|engleza|romana|germana|franceza|spaniola|italiana)\b/)?.[1];
      out.language = LANGUAGE_NAMES[lang] || "English";
    }
    return out;
  }
  return null;
}

// "Years in software engineering" asks for the whole career, not a skill.
const GENERIC_FIELDS =
  /^(experience|professional|work|relevant|industry|total|years?|this (role|field|position|industry)|(a )?similar (role|position)|it|tech|technology|software|software (engineering|development)|engineering|development|programming|data engineering|(the )?field|related field|our industry|domeniu|it ul)$/;

const LANGUAGE_NAMES = {
  english: "English", engleza: "English", romanian: "Romanian", romana: "Romanian", german: "German", germana: "German",
  french: "French", franceza: "French", spanish: "Spanish", spaniola: "Spanish", italian: "Italian", italiana: "Italian",
  dutch: "Dutch", hungarian: "Hungarian", polish: "Polish", portuguese: "Portuguese"
};

// ---------------------------------------------------------------------------
// Skills and the master resume (source 3)
// ---------------------------------------------------------------------------

const SKILL_ALIASES = {
  "apache kafka": "kafka", "kafka streams": "kafka", "apache spark": "spark", "pyspark": "spark", "spark sql": "spark",
  "postgres": "postgresql", "k8s": "kubernetes", "js": "javascript", "ts": "typescript", "golang": "go",
  "node": "node.js", "nodejs": "node.js", "node js": "node.js", "react.js": "react", "reactjs": "react",
  "amazon web services": "aws", "google cloud platform": "gcp", "google cloud": "gcp", "c sharp": "c#",
  "elastic search": "elasticsearch", "mongo": "mongodb", "py": "python", "python 3": "python", "python3": "python"
};

export function skillKey(text) {
  let s = normalizeQuestion(text)
    .replace(/\b(the|a|an|and|or|technologies|technology|framework|language|platform|tools?|stack|ecosystem|professionally|commercially|in production|experience)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (SKILL_ALIASES[s]) return SKILL_ALIASES[s];
  s = s.replace(/^apache /, "");
  return SKILL_ALIASES[s] || s;
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
  ian: 0, mai: 4, iun: 5, iul: 6, noi: 10, ianuarie: 0, februarie: 1, martie: 2, aprilie: 3, iunie: 5, iulie: 6, august: 7,
  septembrie: 8, octombrie: 9, noiembrie: 10, decembrie: 11, january: 0, february: 1, march: 2, april: 3, june: 5, july: 6,
  september: 8, october: 9, november: 10, december: 11 };

const DATE = "(?:([A-Za-zăâîșțĂÂÎȘȚ]{3,10})\\.? )?(\\d{4})";
const RANGE = new RegExp(`${DATE}\\s*(?:-|–|—|to|până la|pana la)\\s*(?:(present|current|now|today|prezent|in prezent|în prezent)|${DATE})`, "i");

// A month index (year*12 + month) for "Mar 2020" or "2020" (January, or
// December for an end).
function monthOf(name, year, end) {
  const m = name ? MONTHS[String(name).toLowerCase().slice(0, 4).replace(/\.$/, "")] ?? MONTHS[String(name).toLowerCase().slice(0, 3)] : null;
  return Number(year) * 12 + (m ?? (end ? 11 : 0));
}

// Roles of the master resume: { title, company, start, end, text } with
// start and end as month indexes (end inclusive), most recent first.
export function parseRoles(master, now = new Date()) {
  const lines = String(master || "").split(/\r?\n/);
  const nowMonth = now.getFullYear() * 12 + now.getMonth();
  const roles = [];
  let section = null;
  let current = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^[A-Z][A-Z &/()-]{3,}$/.test(line)) {
      section = line;
      current = null;
      continue;
    }
    if (section && !/EXPERIENCE|EMPLOYMENT|WORK HISTORY|CAREER/.test(section)) continue;
    const m = line.match(RANGE);
    if (m && line.length < 240) {
      const start = monthOf(m[1], m[2], false);
      const end = m[3] ? nowMonth : monthOf(m[4], m[5], true);
      const parts = line.replace(RANGE, "").split(/\s*[|·•]\s*|\s+[-–—]\s+|\s*,\s*(?=[A-Z])/).map((p) => p.trim()).filter(Boolean);
      current = { title: parts[0] || "", company: parts[1] || "", start, end: Math.min(end, nowMonth), current: !!m[3], text: line };
      roles.push(current);
      continue;
    }
    if (current && line) current.text += `\n${line}`;
  }
  return roles.sort((a, b) => b.end - a.end || b.start - a.start);
}

// Months covered by these roles, overlaps counted once.
export function monthsCovered(roles) {
  const months = new Set();
  for (const r of roles) for (let m = r.start; m <= r.end; m++) months.add(m);
  return months.size;
}

const mentions = (text, skill) => {
  const t = ` ${normalizeQuestion(text).replace(/\bapache /g, "")} `;
  const names = [skill, ...Object.entries(SKILL_ALIASES).filter(([, v]) => v === skill).map(([k]) => k)];
  return names.some((n) => t.includes(` ${normalizeQuestion(n)} `));
};

// Facts from the master resume: years in all and per skill, the current
// title and employer, the highest degree, its school and year.
export function resumeFacts(master, now = new Date()) {
  const roles = parseRoles(master, now);
  const total = monthsCovered(roles);
  const education = [];
  let section = null;
  for (const raw of String(master || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (/^[A-Z][A-Z &/()-]{3,}$/.test(line)) {
      section = line;
      continue;
    }
    if (!section || !/EDUCATION|STUDII/.test(section) || !line) continue;
    const year = line.match(/\b(19|20)\d{2}\b(?!.*\b(19|20)\d{2}\b)/)?.[0];
    if (!year) continue;
    const parts = line.split(/\s*\|\s*/);
    const degreeText = parts[0] || "";
    education.push({
      degree: degreeText.split(",")[0].trim(),
      field: degreeText.split(",").slice(1).join(",").trim(),
      school: parts[1] || "",
      year: Number(year),
      rank: degreeRank(degreeText)
    });
  }
  education.sort((a, b) => b.rank - a.rank || b.year - a.year);
  const now0 = roles.find((r) => r.current) || roles[0] || null;
  return {
    roles,
    totalMonths: total,
    totalYears: Math.floor(total / 12),
    currentTitle: now0?.title || "",
    currentCompany: now0?.company || "",
    education,
    highest: education[0] || null,
    skillMonths(skill) {
      return monthsCovered(roles.filter((r) => mentions(r.text, skillKey(skill))));
    },
    skillYears(skill) {
      return Math.floor(this.skillMonths(skill) / 12);
    }
  };
}

function degreeRank(text) {
  const t = normalizeQuestion(text);
  if (/\b(phd|ph d|doctor|doctorate|doctorat)\b/.test(t)) return 5;
  if (/\b(master|msc|m sc|mba|ma|meng|masterat)\b/.test(t)) return 4;
  if (/\b(bachelor|bsc|b sc|ba|beng|licenta|engineer'?s degree|inginer)\b/.test(t)) return 3;
  if (/\b(associate)\b/.test(t)) return 2;
  if (/\b(baccalaureate|high school|bacalaureat|liceu)\b/.test(t)) return 1;
  return 0;
}

// ---------------------------------------------------------------------------
// Option matching (source 4)
// ---------------------------------------------------------------------------

const fold = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

const YES = /^(yes|da|y|true|ja|oui|si|i am\b|i do\b|i have\b|i will\b|i can\b|i agree|i accept|agree|accept)/;
const NO = /^(no|nu|n|false|nein|non|i am not|i do not|i don'?t|i will not|i won'?t|i cannot|i can'?t|i have not|i haven'?t|not\b)/;
const DECLINE_RE = /prefer not|decline|don'?t wish|do not wish|choose not|rather not|not (to )?(say|disclose|answer|specify|declare)|no answer|nu doresc|prefer sa nu|nu declar/;

const CEFR = [
  ["a1", /\b(a1|beginner|basic|incepator|elementar|elementary)\b/],
  ["a2", /\b(a2|elementary|pre ?intermediate|elementar)\b/],
  ["b1", /\b(b1|intermediate|mediu|intermediar)\b/],
  ["b2", /\b(b2|upper ?intermediate|good|bun)\b/],
  ["c1", /\b(c1|advanced|avansat|professional working|fluent)\b/],
  ["c2", /\b(c2|proficient|proficiency|mastery|full professional|fluent|expert)\b/],
  ["native", /\b(native|mother tongue|bilingual|nativ|limba materna|first language)\b/]
];

const cefrOf = (text) => {
  const t = fold(text);
  for (const [level, re] of CEFR.slice().reverse()) if (re.test(t)) return level;
  return null;
};

const COUNTRY_NAMES = {
  romania: ["romania", "românia", "ro", "rou"], germany: ["germany", "germania", "deutschland", "de", "deu"],
  "united states": ["united states", "united states of america", "usa", "us", "statele unite"],
  "united kingdom": ["united kingdom", "uk", "great britain", "gb", "marea britanie", "england"],
  netherlands: ["netherlands", "the netherlands", "olanda", "nl", "holland"], france: ["france", "franta", "fr"],
  spain: ["spain", "spania", "es"], italy: ["italy", "italia", "it"], poland: ["poland", "polonia", "pl"],
  hungary: ["hungary", "ungaria", "hu"], moldova: ["moldova", "republic of moldova", "republica moldova", "md"],
  ireland: ["ireland", "irlanda", "ie"], portugal: ["portugal", "portugalia", "pt"], austria: ["austria", "at"],
  belgium: ["belgium", "belgia", "be"], switzerland: ["switzerland", "elvetia", "ch"], canada: ["canada", "ca"]
};
const countryKey = (text) => {
  const t = fold(text).replace(/\s*\(.*\)\s*/, " ").trim();
  return Object.entries(COUNTRY_NAMES).find(([, names]) => names.some((n) => fold(n) === t))?.[0] || null;
};

const WORK_MODE_WORDS = {
  remote: /\b(remote|fully remote|work from home|wfh|anywhere|la distanta|telemunca|de acasa)\b/,
  hybrid: /\b(hybrid|hibrid|flexible)\b/,
  onsite: /\b(on ?site|in (the )?office|office based|la birou|la sediu)\b/
};

// A number in a range option: "3-5", "6 - 10 years", "10+", "More than 10",
// "Less than 1", "10 or more", "0-2 ani".
function rangeOf(option) {
  const t = fold(option);
  let m = t.match(/(\d+(?:\.\d+)?)\s*(?:-|–|to|pana la)\s*(\d+(?:\.\d+)?)/);
  if (m) return [Number(m[1]), Number(m[2])];
  m = t.match(/(\d+)\s*\+|(more|over|greater) than (\d+)|(\d+) (or more|and above|plus)|peste (\d+)|mai mult de (\d+)/);
  if (m) {
    const n = Number(m[1] ?? m[3] ?? m[4] ?? m[6] ?? m[7]);
    return [m[1] !== undefined || m[4] !== undefined ? n : n + 0.0001, Infinity];
  }
  m = t.match(/(less|fewer) than (\d+)|under (\d+)|sub (\d+)|mai putin de (\d+)/);
  if (m) return [-Infinity, Number(m[2] ?? m[3] ?? m[4] ?? m[5]) - 0.0001];
  m = t.match(/^(\d+)(\s|$)/);
  if (m) return [Number(m[1]), Number(m[1])];
  return null;
}

// A length of time in days, as [from, to]: "30 days" [30, 30], "1 month"
// [30, 30], "Available immediately" [0, 0], "3 months or more" [90, ∞].
const UNIT_DAYS = [
  [/^(day|zi)/, 1],
  [/^(week|sapt)/, 7],
  [/^(month|lun)/, 30],
  [/^(year|an)/, 365]
];
const WORD_NUMBERS = { an: 1, a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, eight: 8, twelve: 12, o: 1, una: 1, doua: 2, trei: 3 };
function daysOf(text) {
  const t = fold(text);
  if (/\b(immediately|immediate|asap|right away|no notice|none|imediat)\b|^0$/.test(t)) return [0, 0];
  const m = t.match(/\b(\d+(?:\.\d+)?|an|a|one|two|three|four|five|six|eight|twelve|o|una|doua|trei)\s*(days?|weeks?|months?|years?|zile|zi|saptamani|saptamana|luni|luna|ani|an)\b/);
  if (!m) return null;
  const n = /\d/.test(m[1]) ? Number(m[1]) : WORD_NUMBERS[m[1]];
  const days = n * UNIT_DAYS.find(([re]) => re.test(m[2]))[1];
  if (/\bor (more|longer)\b|\+|\b(more|longer|over) than\b|\bat least\b|\bpeste\b/.test(t)) return [days, Infinity];
  if (/\b(less|fewer|shorter) than\b|\bunder\b|\bwithin\b|\bsub\b/.test(t)) return [0, days];
  return [days, days];
}

// The option that is the same length of time (a month taken as 28 to 32
// days), or whose range holds it. Never a shorter or longer one.
function durationOption(answer, list) {
  const want = daysOf(answer);
  if (!want || want[0] !== want[1]) return null;
  const v = want[0];
  const fits = list
    .map((o) => [o, daysOf(o)])
    .filter(([, r]) => r && v >= r[0] - 2 && v <= r[1] + 2)
    .sort(([, a], [, b]) => Math.abs(v - a[0]) - Math.abs(v - b[0]));
  return fits[0]?.[0] || null;
}

// The form's option for an answer: { option, confidence } — "exact" for the
// same words, "synonym" for a rule (yes/Da, 12 → "10+", C1 → Advanced, a
// country's other name, prefer not to say → the form's decline), "guess" for
// anything looser. Null when no option fits.
export function matchOption(answer, options, { intent = null } = {}) {
  const list = (options || []).filter((o) => String(o ?? "").trim());
  if (!list.length || answer === null || answer === undefined || answer === "") return null;
  const a = fold(answer);
  const exact = list.find((o) => fold(o) === a);
  if (exact) return { option: exact, confidence: "exact" };

  if (a === fold(DECLINE) || DECLINE_RE.test(a)) {
    const o = list.find((x) => DECLINE_RE.test(fold(x)));
    return o ? { option: o, confidence: "synonym" } : null;
  }

  const isYes = YES.test(a) && !NO.test(a);
  const isNo = NO.test(a);
  if (isYes || isNo) {
    const want = isYes ? YES : NO;
    const hits = list.filter((o) => want.test(fold(o)) && !(isYes && NO.test(fold(o))));
    if (hits.length) return { option: hits.sort((x, y) => x.length - y.length)[0], confidence: "synonym" };
  }

  const n = typeof answer === "number" ? answer : /^\d+(\.\d+)?$/.test(a) ? Number(a) : null;
  if (n !== null) {
    const ranged = list.map((o) => [o, rangeOf(o)]).filter(([, r]) => r);
    const hit = ranged.find(([, [lo, hi]]) => n >= lo && n <= hi);
    if (hit) return { option: hit[0], confidence: "synonym" };
  }

  if (intent === "notice_period" || intent === "earliest_start") {
    const hit = durationOption(answer, list);
    if (hit) return { option: hit, confidence: "synonym" };
  }

  const level = intent === "language_level" || /^(a1|a2|b1|b2|c1|c2|native)$/.test(a) ? cefrOf(a) : null;
  if (level) {
    const hit = list.find((o) => cefrOf(o) === level) || list.find((o) => fold(o).startsWith(level));
    if (hit) return { option: hit, confidence: "synonym" };
  }

  const country = countryKey(a);
  if (country) {
    const hit = list.find((o) => countryKey(o) === country);
    if (hit) return { option: hit, confidence: "synonym" };
  }

  for (const [mode, re] of Object.entries(WORK_MODE_WORDS)) {
    if (a === mode || re.test(a)) {
      const hit = list.find((o) => re.test(fold(o)));
      if (hit) return { option: hit, confidence: "synonym" };
    }
  }

  // Looser: one contains the other, or most words shared. A guess.
  const contains = list.filter((o) => fold(o).includes(a) || a.includes(fold(o)));
  if (contains.length === 1) return { option: contains[0], confidence: "guess" };
  const words = (s) => new Set(fold(s).split(/[^a-z0-9+#]+/).filter((w) => w.length > 1));
  const aw = words(a);
  let best = null;
  for (const o of list) {
    const ow = words(o);
    const shared = [...aw].filter((w) => ow.has(w)).length;
    const score = shared / Math.max(1, Math.min(aw.size, ow.size));
    if (score >= 0.6 && (!best || score > best.score)) best = { option: o, score };
  }
  return best ? { option: best.option, confidence: "guess" } : null;
}

// ---------------------------------------------------------------------------
// Answering a field (task 9.2)
// ---------------------------------------------------------------------------

const FILE_KINDS = new Set(["file"]);
// An accept list of nothing but video types or extensions.
const VIDEO_ONLY = /^\s*(video\/[^,]*|\.(mp4|mpg|mpeg|avi|mov|mkv|wmv|ogv|webm|flv|m4v))(\s*,\s*(video\/[^,]*|\.(mp4|mpg|mpeg|avi|mov|mkv|wmv|ogv|webm|flv|m4v)))*\s*$/i;
const CHOICE_KINDS = new Set(["select", "dropdown", "radio", "checkboxes"]);
const OPEN_INTENTS = new Set(["why_company", "additional_info"]);

const yesNo = (v) => (v === "yes" ? "Yes" : v === "no" ? "No" : null);

// An ISO date for "2027-01-15", "Immediately", "2 weeks", "1 month after an
// offer", from `now`.
export function startDate(text, now = new Date()) {
  const t = fold(text);
  if (!t) return null;
  const iso = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) return iso[0];
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (/\b(immediately|asap|now|imediat|oricand)\b/.test(t)) return toIso(d);
  const m = t.match(/(\d+|one|two|three|four|six)\s*(day|week|month|zi|zile|saptamani|saptamana|luna|luni)/);
  if (!m) return null;
  const n = { one: 1, two: 2, three: 3, four: 4, six: 6 }[m[1]] ?? Number(m[1]);
  if (/^(day|zi)/.test(m[2])) d.setDate(d.getDate() + n);
  else if (/^(week|sapt)/.test(m[2])) d.setDate(d.getDate() + 7 * n);
  else d.setMonth(d.getMonth() + n);
  return toIso(d);
}
const toIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// The value from the applicant's details (source 1), or null.
function fromDetails(intent, d, prefs, region) {
  switch (intent.intent) {
    case "first_name":
    case "preferred_name":
      return d.name.first || null;
    case "middle_name":
      return d.name.middle || null;
    case "last_name":
      return d.name.last || null;
    case "full_name":
      return d.name.full || null;
    case "email":
    case "email_confirm":
      return d.email || null;
    case "phone":
      return d.phone.number ? d.phone : null;
    case "phone_code":
      return d.phone.code || null;
    case "linkedin":
      return d.links.linkedin || null;
    case "github":
      return d.links.github || null;
    case "portfolio":
      return d.links.portfolio || null;
    case "city":
      return d.address.city || null;
    case "location":
      return d.address.city ? { city: d.address.city, country: d.address.country, text: [d.address.city, d.address.country].filter(Boolean).join(", ") } : null;
    case "country":
      return d.address.country || null;
    case "postcode":
      return d.address.postcode || null;
    case "state":
      return d.address.state || null;
    case "address":
      return d.address.street || d.address.line || null;
    case "notice_period":
      return d.noticePeriod || null;
    case "earliest_start":
      return d.earliestStart || null;
    case "salary":
      return d.salary.amount ? [d.salary.amount, d.salary.currency].filter(Boolean).join(" ") : null;
    case "relocation":
      return yesNo(d.relocation);
    case "work_mode":
      return d.workMode || null;
    case "language_level": {
      const hit = d.languages.find((l) => fold(l.language) === fold(intent.language));
      return hit?.level || null;
    }
    case "work_auth":
    case "sponsorship": {
      const map = intent.intent === "work_auth" ? d.workAuth : d.sponsorship;
      const where = intent.region || region;
      let v = where ? pairValue(map, where) : null;
      if (v === null && where && EU_COUNTRIES.includes(where)) v = pairValue(map, "EU");
      return yesNo(String(v || "").toLowerCase());
    }
    case "gender":
      return d.diversity.gender;
    case "ethnicity":
      return d.diversity.ethnicity;
    case "veteran":
      return d.diversity.veteran;
    case "disability":
      return d.diversity.disability;
    case "pronouns":
      return null;
    case "consent_processing":
      return true;
    case "consent_marketing":
      return !!prefs.consentMarketing;
    case "consent_talent_pool":
      return !!prefs.consentTalentPool;
    case "attestation":
      return prefs.attestation ? true : null;
    default:
      return null;
  }
}

// From the master resume (source 3), or null. Never for a protected intent.
function fromResume(intent, facts) {
  if (!facts) return null;
  switch (intent.intent) {
    case "years_experience":
      return facts.totalMonths ? facts.totalYears : null;
    case "years_skill": {
      const months = facts.skillMonths(intent.skill);
      return months ? Math.floor(months / 12) : 0;
    }
    case "current_title":
      return facts.currentTitle || null;
    case "current_company":
      return facts.currentCompany || null;
    case "degree":
      return facts.highest?.degree || null;
    case "school":
      return facts.highest?.school || null;
    case "graduation_year":
      return facts.highest?.year ? String(facts.highest.year) : null;
    case "field_of_study":
      return facts.highest?.field || null;
    default:
      return null;
  }
}

// A stored answer to this question (source 2): the same question, else one
// with the same intent (not for per-country questions, whose answers differ
// by country).
function fromStored(field, intent, answers) {
  const exact = answers.find((a) => a.key === normalizeQuestion(field.question));
  if (exact) return exact.answer;
  if (!intent || intent.region || intent.skill || intent.language) return null;
  const same = answers.find((a) => intentOf(a.question)?.intent === intent.intent);
  return same ? same.answer : null;
}

// The answer to one field of the form:
//   { value, source, confidence, intent, allowed, why? }
// `value` is what the kit sets (text, an option's words, true/false, a date,
// { code, number } for a phone, { city, country } for a location, a file
// request). `allowed` says whether it may be used in this mode; a required
// field without an allowed answer goes to Needs you with `why`.
//
// ctx: { details, preferences, answers (stored), facts, mode, region, now,
//        coverText, generated: { question -> text } }
export function answerField(field, ctx) {
  const intent = intentOf(field.question) || (field.kind === "file" ? null : null);
  const automatic = ctx.mode === "automatic";
  const none = (why) => ({ value: null, source: null, confidence: null, intent: intent?.intent || null, allowed: false, why });
  const done = (value, source, confidence = "exact") => {
    const allowed = !(automatic && confidence === "guess");
    return { value, source, confidence, intent: intent?.intent || null, protected: !!intent?.protected, allowed, why: allowed ? null : `only a guess for "${field.question}"` };
  };

  // Files: the resume, the cover letter; anything else is the person's. A
  // video answer (Recruitee's recorder, an upload that takes only video) is
  // recorded by the person in the tab.
  if (FILE_KINDS.has(field.kind)) {
    if (field.widget === "video" || VIDEO_ONLY.test(field.accept || "")) {
      return none(`"${field.question}" asks for a video: record it in the tab, then press Continue`);
    }
    const which = intent?.intent === "cover_letter" ? "cover" : intent?.intent === "resume" || /resume|cv|curriculum/i.test(field.question) ? "resume" : null;
    if (!which) return none(`no file for "${field.question}"`);
    const format = pickFile(field.accept);
    if (!format) return none(`"${field.question}" takes neither PDF nor Word (${field.accept})`);
    return done({ file: which, format }, "record");
  }

  // Sources 1 and 2: the details, then the stored answers.
  let value = intent ? fromDetails(intent, ctx.details, ctx.preferences || {}, ctx.region) : null;
  let source = value !== null && value !== undefined ? "details" : null;
  if (source === null) {
    const stored = fromStored(field, intent, ctx.answers || []);
    if (stored !== null) {
      value = stored;
      source = "stored";
    }
  }

  // Protected: nothing further.
  if (source === null && intent?.protected) return none(`"${field.question}" is answered only from your details or stored answers`);
  if (source === null && intent?.intent === "attestation") return none(`"${field.question}" is ticked only when the profile allows the attestation`);

  // Source 3: the master resume.
  if (source === null && intent) {
    const derived = fromResume(intent, ctx.facts);
    if (derived !== null && derived !== undefined) {
      value = derived;
      source = "derived";
    }
  }

  // The cover letter, as text.
  if (source === null && intent?.intent === "cover_letter" && ctx.coverText) {
    value = fitText(ctx.coverText, field.maxLength);
    source = "record";
  }

  // Shape the value for the field.
  if (source !== null) {
    if (field.kind === "checkbox") return done(value === true || /^(yes|true|da)$/i.test(String(value)), source);
    if (field.kind === "date") {
      const iso = startDate(value, ctx.now || new Date());
      return iso ? done(iso, source) : none(`"${value}" is not a date for "${field.question}"`);
    }
    if (field.kind === "phone") return done(typeof value === "object" ? value : { number: String(value), full: String(value) }, source);
    if (field.kind === "location") return done(typeof value === "object" ? value : { city: String(value) }, source);
    if (CHOICE_KINDS.has(field.kind)) {
      const asText = (v) => (typeof v === "object" && v?.text ? v.text : typeof v === "boolean" ? (v ? "yes" : "no") : v);
      let text = asText(value);
      let hit = matchOption(text, field.options, { intent: intent?.intent });
      // The profile's value fits no option: the person's own answer to this
      // question, if they gave one, may.
      if (!hit && source === "details") {
        const stored = fromStored(field, intent, ctx.answers || []);
        const again = stored !== null ? matchOption(asText(stored), field.options, { intent: intent?.intent }) : null;
        if (again) {
          [text, hit, source] = [asText(stored), again, "stored"];
        }
      }
      if (!hit) return none(`no option of "${field.question}" fits "${text}"`);
      if (intent?.protected && hit.confidence === "guess") return none(`no option of "${field.question}" clearly fits "${text}"`);
      return done(hit.option, hit.confidence === "exact" ? source : "option", hit.confidence);
    }
    const text = typeof value === "object" ? value.text || value.full || "" : String(value);
    // A number box takes the number alone: "91000 EUR" is 91000, "30 days" 30.
    if (field.kind === "number") {
      const n = numberIn(text);
      return n !== null ? done(n, source) : none(`"${text}" is not a number for "${field.question}"`);
    }
    return done(fitText(text, field.maxLength), source);
  }

  // Source 5: generated, for open questions only.
  const open = (field.kind === "textarea" || field.kind === "richtext") && (!intent || OPEN_INTENTS.has(intent.intent));
  if (open) {
    if (!field.required && !(intent && OPEN_INTENTS.has(intent.intent) && intent.intent === "why_company")) return none(null);
    if (ctx.preferences?.generatedAnswers === false) return none(`"${field.question}" is an open question and generated answers are off`);
    const cached = ctx.generated?.[normalizeQuestion(field.question)];
    if (cached) return done(fitText(cached, field.maxLength), "generated");
    return { ...none(null), generate: true };
  }

  return none(field.required ? `no answer for "${field.question}"` : null);
}

// The first number in an answer, its thousands separators dropped:
// "91,000 EUR" → "91000", "€ 4.500" → "4500", "60k" → "60000",
// "2.5 years" → "2.5".
export function numberIn(text) {
  const m = String(text ?? "")
    .replace(/(\d)[,.\s\u00a0'](?=\d{3}(?!\d))/g, "$1")
    .match(/(-?\d+(?:[.,]\d+)?)\s*(k\b)?/i);
  if (!m) return null;
  const n = m[1].replace(",", ".");
  return m[2] ? String(Math.round(Number(n) * 1000)) : n;
}

// Text cut to a limit at the last sentence (or word) that fits.
export function fitText(text, max) {
  const s = String(text ?? "").trim();
  if (!max || s.length <= max) return s;
  const cut = s.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(".\n"));
  if (end > max * 0.5) return cut.slice(0, end + 1);
  const space = cut.lastIndexOf(" ");
  return space > 0 ? cut.slice(0, space) : cut;
}

// A page in a language the bank does not read: not English or Romanian, and
// not one question recognised.
export function languageStop(scan) {
  const lang = String(scan?.lang || "").split("-")[0];
  if (!lang || lang === "en" || lang === "ro") return null;
  const known = (scan.fields || []).some((f) => intentOf(f.question));
  return known ? null : { kind: "language", reason: `the form is in "${lang}", which BidBot does not read` };
}
