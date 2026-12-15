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

// ---------------------------------------------------------------------------
// Lengthening short bullets
//
// A model cannot count words as it writes: asked for at least 25, it writes
// about 25, and its bullets get shorter role by role. Writing the whole
// answer again only moves the short bullets somewhere else. So the bullets
// under the fewest words go back on their own, each beside its role, and
// come back longer. Each rewrite is checked before it is used: as long as
// the rule asks, not a run-on, every figure and every <strong> keyword of
// the original kept, no other markup, no banned word, no placeholder. One
// that fails the check leaves its original in place.
// ---------------------------------------------------------------------------

// The words a rewrite is asked for: a little over the floor, since a model
// aims for the number it is given and lands either side of it.
export const lengthTarget = (minWords) => ({ from: minWords + 5, to: minWords + 10 });
// Past this a rewrite reads as a run-on, and is not used.
const longestRewrite = (minWords) => Math.max(minWords * 2, minWords + 20);

// The bullets under the rule's fewest words, in resume order, each with its
// role and all of the role's bullets. Empty when the rule is off.
export function shortBullets(parsed, rules) {
  if (!rules?.minWords) return [];
  const out = [];
  (Array.isArray(parsed?.EXPERIENCE) ? parsed.EXPERIENCE : []).forEach((entry, i) => {
    const role = roleOf(entry);
    if (!role) return;
    role.bullets.forEach((bullet, j) => {
      const words = wordsIn(bullet);
      if (words >= rules.minWords) return;
      out.push({
        id: `${i + 1}.${j + 1}`,
        role: i,
        bullet: j,
        company: text(role.company) || `role ${i + 1}`,
        title: text(role.title),
        dates: text(role.dates),
        text: String(bullet),
        words,
        roleBullets: role.bullets.map(String)
      });
    });
  });
  return out;
}

// The request for those bullets: a fixed instruction, and as JSON each role
// that has one, once, with all its bullets in order and an id on each to
// lengthen. Nothing from the profile's prompt, master resume or the job goes
// with them; the bullets already carry the job's terms.
export function lengthenMessages(items, rules) {
  const { from, to } = lengthTarget(rules.minWords);
  const banned = rules.banned?.length ? rules.banned.map((w) => `"${w}"`).join(", ") : "";
  const system = [
    "You lengthen resume bullets that are too short.",
    "Each role below lists its bullets in order. Rewrite only the bullets that have an id; the others are there so you know the role.",
    `Rewrite each of those bullets to ${from}-${to} words, and never fewer than ${rules.minWords}, by adding concrete technical detail about its problem, its solution or its impact.`,
    "- Keep its meaning and its opening verb.",
    "- Keep every figure (number or percentage) exactly as written.",
    "- Keep every <strong>...</strong> keyword exactly as written, tags included. Use no other markup.",
    "- Add no employer, client, product, figure or technology that is not already in the bullet or in its role's other bullets.",
    "- Do not repeat what the role's other bullets already say.",
    ...(banned ? [`- Never use these words, in any tense: ${banned}.`] : []),
    'Return only JSON, with no code fence: {"bullets": [{"id": "<id>", "text": "<the rewritten bullet>"}]}, one entry for each bullet with an id, same ids.'
  ].join("\n");
  const roles = new Map();
  for (const it of items) {
    if (!roles.has(it.role)) {
      roles.set(it.role, {
        role: [it.title, it.company, it.dates].filter(Boolean).join(" | "),
        bullets: it.roleBullets.map((text) => ({ text }))
      });
    }
    roles.get(it.role).bullets[it.bullet] = { id: it.id, words: it.words, text: it.text };
  }
  // Compact: indentation would be paid for in tokens.
  const user = JSON.stringify({ roles: [...roles.values()] });
  return [
    { role: "system", content: system },
    { role: "user", content: user }
  ];
}

const strongTerms = (s) => [...String(s).matchAll(/<strong>([\s\S]*?)<\/strong>/gi)].map((m) => m[1].trim());
const figures = (s) => plain(s).match(/\d+(?:[.,]\d+)*/g) || [];
const OTHER_MARKUP = /<(?!\/?strong>)[^>]*>/i;

// Why a rewrite cannot replace its bullet, or null when it can.
function rewriteProblem(original, rewrite, rules) {
  if (typeof rewrite !== "string" || !rewrite.trim()) return "no rewrite came back";
  const n = wordsIn(rewrite);
  if (n < rules.minWords) return `${n} words, at least ${rules.minWords}`;
  if (n > longestRewrite(rules.minWords)) return `${n} words, too long`;
  if (OTHER_MARKUP.test(rewrite)) return "markup other than <strong>";
  const kept = strongTerms(rewrite).map(norm);
  const lost = strongTerms(original).find((t) => !kept.includes(norm(t)));
  if (lost !== undefined) return `the keyword "${lost}" was dropped`;
  const nums = figures(rewrite);
  const changed = figures(original).find((f) => !nums.includes(f));
  if (changed !== undefined) return `the figure ${changed} was dropped`;
  const word = (rules.banned || []).find((w) => bannedRe(w).test(plain(rewrite)) && !bannedRe(w).test(plain(original)));
  if (word) return `uses "${word}"`;
  // match, not test: PLACEHOLDER is global, and test would keep its place.
  if (rewrite.match(PLACEHOLDER)) return "a placeholder";
  return null;
}

// JSON as a model writes it: fenced or not, with words around it.
function readJson(raw) {
  const s = String(raw ?? "").replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "");
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("the answer has no JSON object");
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch (err) {
    throw new Error(`the answer's JSON could not be read (${err.message})`);
  }
}

function withBullet(entry, j, value) {
  if (Array.isArray(entry)) {
    const copy = [...entry];
    copy[4 + j] = value;
    return copy;
  }
  const bullets = [...entry.bullets];
  bullets[j] = value;
  return { ...entry, bullets };
}

// The answer to lengthenMessages, applied to a copy of `parsed`. Throws when
// the answer cannot be read at all. `lengthened` lists the bullets replaced,
// `kept` the ones left as they were and why.
export function applyLengthened(parsed, items, raw, rules) {
  const data = readJson(raw);
  const list = Array.isArray(data?.bullets) ? data.bullets : [];
  const byId = new Map(list.filter((b) => b && typeof b === "object").map((b) => [String(b.id), b.text]));
  const experience = [...parsed.EXPERIENCE];
  const lengthened = [];
  const kept = [];
  for (const it of items) {
    const rewrite = byId.get(it.id);
    const name = `${it.company} bullet ${it.bullet + 1}`;
    const problem = rewriteProblem(it.text, rewrite, rules);
    if (problem) {
      kept.push({ id: it.id, name, why: problem });
      continue;
    }
    const value = rewrite.trim();
    experience[it.role] = withBullet(experience[it.role], it.bullet, value);
    lengthened.push({ id: it.id, name, from: it.words, to: wordsIn(value) });
  }
  return { parsed: { ...parsed, EXPERIENCE: experience }, lengthened, kept };
}
