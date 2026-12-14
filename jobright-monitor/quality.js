// Quality rules and the gate (tasks 5.1–5.2).
//
// A profile may say what a good answer looks like: the roles it must list,
// with their titles and dates unchanged; how many bullets each role has; how
// many skill lines; how long a bullet must be; words a bullet must never use;
// the headline. They are kept on the profile as plain text, the way the panel
// shows them, so Save, Save as, Load and the templates carry them with no
// extra work. parseRules turns that text into rules; checkAnswer holds a
// parsed answer against them and lists every failure in words a person can
// act on — "Deloitte: 4 bullets, expected 5".
//
// Pure: no chrome.*, so the worker and the tests share it.

export const QUALITY_FIELDS = [
  "qualityRoles",
  "qualityBullets",
  "qualitySkillLines",
  "qualityMinWords",
  "qualityBanned",
  "qualityHeadline"
];

// The EU templates' rules, matching what their prompts ask for. The headline
// is the one thing that differs between the two.
const EU_ROLES = [
  "Senior Software Engineer | eSolutions.tech | Bucharest, Romania | Mar 2020 - Present",
  "Big Data Engineer | Deloitte | Bucharest, Romania | May 2019 - Feb 2020",
  "Software Engineer | ALTEN Romania | Bucharest, Romania | Mar 2018 - May 2019",
  "Software Engineer | Bigstep | Bucharest, Romania | May 2014 - Feb 2018",
  "Junior Software Developer | Info World | Bucharest, Romania | Jul 2013 - Sep 2013"
].join("\n");

export const EU_QUALITY = {
  qualityRoles: EU_ROLES,
  qualityBullets: "7/5/5/5/2",
  qualitySkillLines: "6",
  qualityMinWords: "25",
  // The prompts ban the three verbs "in any tense".
  qualityBanned: "Led, Leading, Architected, Architecting, Collaborated, Collaborating"
};

// ---------------------------------------------------------------------------
// Rules from the profile's text
// ---------------------------------------------------------------------------

const text = (v) => String(v ?? "").trim();

function wholeNumber(raw, label, min, max, errors) {
  const s = text(raw);
  if (!s) return null;
  if (!/^\d+$/.test(s) || Number(s) < min || Number(s) > max) {
    errors.push(`${label} must be a whole number from ${min} to ${max}`);
    return null;
  }
  return Number(s);
}

// { rules, errors }. A field left blank is a rule switched off.
export function parseRules(profile) {
  const errors = [];

  let roles = null;
  const roleLines = text(profile?.qualityRoles).split("\n").map((l) => l.trim()).filter(Boolean);
  if (roleLines.length) {
    roles = [];
    roleLines.forEach((line, i) => {
      const parts = line.split("|").map((p) => p.trim());
      if (parts.length !== 4 || parts.some((p) => !p)) {
        errors.push(`roles, line ${i + 1}: write it as Title | Company | Location | Dates`);
        return;
      }
      const [title, company, location, dates] = parts;
      roles.push({ title, company, location, dates });
    });
  }

  let bullets = null;
  const b = text(profile?.qualityBullets);
  if (b) {
    if (!/^\d+(\s*\/\s*\d+)*$/.test(b)) {
      errors.push("bullets per role must be numbers separated by /, such as 7/5/5/5/2");
    } else {
      bullets = b.split("/").map((n) => Number(n.trim()));
      if (bullets.some((n) => n < 1 || n > 30)) {
        errors.push("each role's bullets must be from 1 to 30");
        bullets = null;
      } else if (roles && roles.length && bullets.length !== roles.length) {
        errors.push(`bullets per role lists ${bullets.length} numbers for ${roles.length} roles`);
      }
    }
  }

  const skillLines = wholeNumber(profile?.qualitySkillLines, "skill lines", 1, 30, errors);
  const minWords = wholeNumber(profile?.qualityMinWords, "words per bullet", 1, 200, errors);
  const banned = [...new Set(text(profile?.qualityBanned).split(/[,\n]/).map((w) => w.trim()).filter(Boolean))];
  const headline = text(profile?.qualityHeadline) || null;

  return { rules: { roles, bullets, skillLines, minWords, banned, headline }, errors };
}

export const hasRules = (rules) =>
  !!(rules && (rules.roles?.length || rules.bullets?.length || rules.skillLines || rules.minWords || rules.banned?.length || rules.headline));

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

// Compared as a reader would: case, spacing and the kind of dash do not count.
const same = (a, b) => norm(a) === norm(b);
const norm = (s) =>
  String(s ?? "")
    .replace(/[‐-―−]/g, "-")
    .replace(/\s*-\s*/g, " - ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

const plain = (s) => String(s ?? "").replace(/<[^>]*>/g, " ");
const wordsIn = (s) => plain(s).split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const bannedRe = (word) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(word)}(?=$|[^\\p{L}\\p{N}])`, "iu");

// Every string in the answer, for the placeholder check.
function strings(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => strings(v, out));
  return out;
}

// A role as the worker's parser gives it — { company, role, location, dates,
// bullets } — or in the answer's own shape, [company, title, location,
// dates, ...bullets].
function roleOf(entry) {
  if (Array.isArray(entry)) {
    const [company, title, location, dates, ...bullets] = entry;
    return { company, title, location, dates, bullets };
  }
  if (entry && typeof entry === "object") {
    const { company, role, location, dates, bullets } = entry;
    return { company, title: role, location, dates, bullets: Array.isArray(bullets) ? bullets : [] };
  }
  return null;
}

const PLACEHOLDER = /\{\{[^{}]*\}\}|\[[^\][\n]{1,40}\]/g;

// The failures of one parsed answer, in order: roles, bullets, words and
// banned words per bullet, skill lines, headline, placeholders, the fixed
// summary. Empty when it passes. `summaryPlaced` is whether the built
// document carries the fixed summary (when the profile has one).
export function checkAnswer(parsed, rules, { fixedSummary = "", summaryPlaced = true, coverletter = "" } = {}) {
  const failures = [];
  const experience = (Array.isArray(parsed?.EXPERIENCE) ? parsed.EXPERIENCE : []).map(roleOf).filter(Boolean);
  const expectedRoles = rules?.roles?.length ? rules.roles.length : rules?.bullets?.length || null;

  if (expectedRoles !== null && experience.length !== expectedRoles) {
    failures.push(`${experience.length} roles, expected ${expectedRoles}`);
  }

  experience.forEach(({ company, title, location, dates, bullets }, i) => {
    const name = text(company) || `role ${i + 1}`;
    const want = rules?.roles?.[i];
    if (want) {
      if (!same(company, want.company)) failures.push(`role ${i + 1}: company "${text(company)}", expected "${want.company}"`);
      if (!same(title, want.title)) failures.push(`${name}: title "${text(title)}", expected "${want.title}"`);
      if (!same(location, want.location)) failures.push(`${name}: location "${text(location)}", expected "${want.location}"`);
      if (!same(dates, want.dates)) failures.push(`${name}: dates "${text(dates)}", expected "${want.dates}"`);
    }

    const wantBullets = rules?.bullets?.[i];
    if (wantBullets !== undefined && bullets.length !== wantBullets) {
      failures.push(`${name}: ${bullets.length} bullet${bullets.length === 1 ? "" : "s"}, expected ${wantBullets}`);
    }

    bullets.forEach((bullet, j) => {
      if (rules?.minWords) {
        const n = wordsIn(bullet);
        if (n < rules.minWords) failures.push(`${name} bullet ${j + 1}: ${n} words, at least ${rules.minWords}`);
      }
      for (const word of rules?.banned || []) {
        if (bannedRe(word).test(plain(bullet))) failures.push(`${name} bullet ${j + 1} uses "${word}"`);
      }
    });
  });

  const skills = Array.isArray(parsed?.SKILLS) ? parsed.SKILLS : [];
  if (rules?.skillLines && skills.length !== rules.skillLines) {
    failures.push(`${skills.length} skill line${skills.length === 1 ? "" : "s"}, expected ${rules.skillLines}`);
  }
  skills.forEach((line, i) => {
    for (const word of rules?.banned || []) {
      if (bannedRe(word).test(plain(line))) failures.push(`skill line ${i + 1} uses "${word}"`);
    }
  });

  if (rules?.headline) {
    const headline = Array.isArray(parsed?.CONTACT) ? parsed.CONTACT[1] : undefined;
    if (!same(headline, rules.headline)) failures.push(`headline "${text(headline)}", expected "${rules.headline}"`);
  }

  const found = new Set();
  for (const s of [...strings(parsed), String(coverletter || "")]) {
    for (const m of s.matchAll(PLACEHOLDER)) found.add(m[0]);
  }
  for (const p of found) failures.push(`placeholder ${p} left in the answer`);

  if (text(fixedSummary) && (!same(parsed?.SUMMARY, fixedSummary) || !summaryPlaced)) {
    failures.push("the fixed summary is missing from the resume");
  }

  return failures;
}

// What the regeneration adds after the job description and master resume.
// The prompt itself is never changed.
export function correctionsText(failures) {
  return [
    "=== CORRECTIONS ===",
    "Your previous answer for this job broke these rules of the prompt. Write the whole answer again, fixing each of them:",
    ...failures.map((f) => `- ${f}`)
  ].join("\n");
}
