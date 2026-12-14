import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';

/** The `users` columns `updateUser` will write, keyed by the camelCase name a
 *  PATCH body uses -- kept next to the table definition rather than inline in
 *  `updateUser` so the two stay easy to compare when a column is added.
 *
 *  Everything Sheet-sync used to keep per tab (Web App URL, Sheet URL, Sheet
 *  tab name, secret) is now one setting shared by every tab -- see
 *  `getSheetSettings`/`updateSheetSettings` -- so only Profile (D) is still a
 *  per-tab column here. `sheet_region`, `sheet_web_app_url`, `sheet_url`,
 *  `sheet_tab_name` and `sheet_secret` stay in the table (dropping a column
 *  is more upheaval than a now-unused one is worth) but nothing reads or
 *  writes them through this map any more. */
const USER_PATCH_FIELDS = {
  name: 'name',
  auto: 'auto',
  applicant: 'sheet_applicant',
};

/** The `settings` keys `updateSheetSettings` will write, keyed by the
 *  camelCase name a PATCH body uses -- see `USER_PATCH_FIELDS` above, which
 *  this mirrors for the one Sheet-sync setting every tab now shares. */
const SHEET_SETTINGS_FIELDS = {
  webAppUrl: 'sheet_web_app_url',
  sheetUrl: 'sheet_url',
  sheetTabName: 'sheet_tab_name',
  secret: 'sheet_secret',
};

/** What `records.apply_status` may hold -- see `setApplyStatus`. */
export const APPLY_STATUSES = ['none', 'applied', 'cancelled'];

/**
 * The server's own database: SQLite through Node's built-in `node:sqlite`, so
 * the archive needs no service and no native build step alongside it.
 *
 * `records` is the log the frontend renders. `drafts` holds the submitted HTML
 * only while a record waits for a human decision -- once it is filed the PDFs
 * on disk are the artefact, so the markup is dropped. `users` is the archive's
 * multi-tab concept: one row per country a human is applying from (the
 * dashboard shows these as tabs), each with their own Automatic/Human-check
 * preference and their own Profile (D) value. `records.user_id` points at
 * one, or is NULL for a submission nobody has attributed yet ("Unassigned").
 *
 * Everywhere else Sheet-sync used to be configured per tab -- the Web App
 * URL, the Sheet URL, the Sheet tab name, the shared secret -- is one setting
 * for the whole archive now, held in `settings` (see `getSheetSettings`):
 * every tab sends its rows to the same Google Sheet, and Column C (Category)
 * is what tells them apart there, not a separate deployment each.
 *
 * `status` is what happened to the documents; `sent_status` is the separate
 * question of whether the row has been copied to the Google Sheet. The two
 * never move together: a row can be filed and not sent, or sent and later
 * rejected.
 */
/**
 * The form of a company name the duplicate rule compares on.
 *
 * The same employer does not come back byte-identical from one board to the
 * next: "Availity" and "Availity, LLC", "Yudrio, Inc." and "Yudrio", "The Home
 * Depot" and "Home Depot". Only what never tells two employers apart goes -- a
 * legal form at the very end, a leading "The", a trailing "(DSS)", accents,
 * punctuation. Anything else stays, so a name kept apart on purpose
 * ("Pyramid Consulting1") is still its own company.
 *
 * jobright-monitor/background.js carries the same function, for telling cards
 * in one run apart before any of them has reached this table. Keep them equal.
 */
const LEGAL_FORM = /[\s,.]+(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|gmbh|plc|ag|sa|bv|pty|pvt|private|lp|llp)\.?$/;

export function companyKey(name) {
  const plain = String(name || '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();
  let core = plain
    .replace(/\s*\([^)]*\)$/, '')
    .replace(/^the\s+/, '')
    .replace(/&/g, ' and ');
  // "Foo Co., Ltd." ends in two of them.
  for (let last = null; last !== core; ) {
    last = core;
    core = core.replace(LEGAL_FORM, '');
  }
  return core.replace(/[^\p{L}\p{N}]+/gu, '') || plain;
}

export class Store {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;

      CREATE TABLE IF NOT EXISTS records (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        company       TEXT NOT NULL,
        job_title     TEXT NOT NULL,
        job_url       TEXT,
        status        TEXT NOT NULL,          -- pending | saved | rejected | failed
        sent_status   TEXT NOT NULL DEFAULT 'unsent',  -- unsent | sent (to the sheet)
        sent_at       TEXT,
        apply_status    TEXT NOT NULL DEFAULT 'none',  -- none | applied | cancelled
        apply_status_at TEXT,
        mode        TEXT NOT NULL,          -- the mode the submission arrived in
        dir_path      TEXT,
        job_des_path  TEXT,
        cover_path    TEXT,
        resume_path   TEXT,
        resume_docx_path TEXT,
        error         TEXT,
        created_at    TEXT NOT NULL,
        decided_at    TEXT
      );

      CREATE TABLE IF NOT EXISTS drafts (
        record_id INTEGER PRIMARY KEY,
        job_des   TEXT,
        cover     TEXT,
        resume    TEXT,
        FOREIGN KEY (record_id) REFERENCES records(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      -- One row per tab the archive tracks -- a country a human is applying
      -- from. COLLATE NOCASE on the name makes lookups (and the UNIQUE
      -- constraint) treat "Sisu" and "sisu" as the same tab, so a padded or
      -- differently-cased name arriving from the extension resolves to the
      -- existing tab instead of forking a near-duplicate.
      CREATE TABLE IF NOT EXISTS users (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        name              TEXT NOT NULL COLLATE NOCASE UNIQUE,
        auto              INTEGER NOT NULL DEFAULT 1,
        sheet_web_app_url TEXT NOT NULL DEFAULT '',
        sheet_url         TEXT NOT NULL DEFAULT '',
        sheet_tab_name    TEXT NOT NULL DEFAULT 'Sheet1',
        sheet_region      TEXT NOT NULL DEFAULT 'US',
        sheet_applicant   TEXT NOT NULL DEFAULT '',
        sheet_secret      TEXT NOT NULL DEFAULT '',
        created_at        TEXT NOT NULL
      );

      -- BidBot's run history: one row per run, skip or miss, as the extension
      -- recorded it. The entry itself is kept whole in data; the columns
      -- beside it are what the list is sorted and labelled by.
      CREATE TABLE IF NOT EXISTS runs (
        id          TEXT PRIMARY KEY,
        kind        TEXT NOT NULL,
        plan_name   TEXT,
        outcome     TEXT NOT NULL,
        started_at  TEXT NOT NULL,
        ended_at    TEXT,
        data        TEXT NOT NULL,
        received_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS runs_started ON runs (started_at DESC);

      CREATE INDEX IF NOT EXISTS records_status ON records (status);
      CREATE INDEX IF NOT EXISTS records_created ON records (created_at DESC);
    `);

    // An archive written before the sheet columns existed opens as it is and
    // grows them here -- CREATE TABLE IF NOT EXISTS leaves an existing table
    // alone, so a new column has to be added to it separately.
    this.addColumn('sent_status', "TEXT NOT NULL DEFAULT 'unsent'");
    this.addColumn('sent_at', 'TEXT');
    this.addColumn('resume_docx_path', 'TEXT');
    this.addColumn('apply_status', "TEXT NOT NULL DEFAULT 'none'");
    this.addColumn('apply_status_at', 'TEXT');

    // A short-lived version kept "applied" as its own 0/1 `applied` column,
    // which could not also say "cancelled". Carry its ticks over to
    // `apply_status`; the old columns stay behind unused, like the per-tab
    // sheet columns on `users`. Safe to repeat on every startup: nothing
    // writes `applied` any more, and a row only moves while still 'none'.
    const columns = this.db.prepare('PRAGMA table_info(records)').all();
    if (columns.some((column) => column.name === 'applied')) {
      this.db.exec(
        `UPDATE records SET apply_status = 'applied', apply_status_at = applied_at
          WHERE applied = 1 AND apply_status = 'none'`,
      );
    }

    this.addColumn('user_id', 'INTEGER');

    // Who applied. Older databases already carry this column from a version
    // that wrote it, which is why it was never declared here -- but a fresh
    // install has no such history, and the duplicate check cannot match on a
    // column that was only ever added by accident.
    this.addColumn('profile', 'TEXT');
    this.db.exec('CREATE INDEX IF NOT EXISTS records_user ON records (user_id)');

    // What the duplicate check compares. Refreshed on every start rather than
    // once, so a change to `companyKey` reaches the rows already here.
    this.addColumn('company_key', 'TEXT');

    // Why BidBot held a submission for review, as a JSON array of reasons --
    // an answer that failed its quality rules twice. Null for everything else.
    this.addColumn('hold_reasons', 'TEXT');

    // The cover letter as it was filed, kept so its Word copy can be built
    // when an application form first asks for one -- in a table of its own, so
    // the record rows the dashboard is sent stay small -- and where that copy
    // went. None on records filed before Word copies of the cover were kept.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cover_sources (
        record_id INTEGER PRIMARY KEY,
        html      TEXT NOT NULL
      );
    `);
    this.addColumn('cover_docx_path', 'TEXT');

    // Receipts (automate-bid-bot, design decision 15): every outcome BidBot
    // records for a record's application -- confirmed, needs you, not
    // confirmed, already applied, closed -- with every field it filled and
    // where each answer came from, the files sent and the confirmation's
    // screenshot on disk. Who applied and why an application was cancelled
    // sit on the record beside its apply_status, and receipt_id points at
    // the receipt that settled it.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS applications (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        record_id       INTEGER NOT NULL,
        outcome         TEXT NOT NULL,
        reason          TEXT,
        site            TEXT,
        adapter         TEXT,
        url             TEXT,
        mode            TEXT,
        submitted_by    TEXT,
        started_at      TEXT,
        submitted_at    TEXT,
        confirmed_at    TEXT,
        confirmation    TEXT,
        fields          TEXT NOT NULL DEFAULT '[]',
        files           TEXT NOT NULL DEFAULT '[]',
        screenshot_path TEXT,
        created_at      TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS applications_record ON applications (record_id, id);
    `);
    this.addColumn('applied_by', 'TEXT');
    this.addColumn('apply_reason', 'TEXT');
    this.addColumn('receipt_id', 'INTEGER');
    this.fillCompanyKeys();
    this.db.exec('CREATE INDEX IF NOT EXISTS records_company_key ON records (company_key)');

    // Every record before this column existed belonged to the one person who
    // used this archive before it had a multi-user concept at all. Give that
    // person a name -- "Sisu" -- and hand them everything already here.
    //
    // Gated on a settings flag rather than "did addColumn just add the
    // column": that would only be true on the exact run that adds it, and a
    // server that happens to restart between the column landing and this
    // backfill running (whether from a crash, a deploy, or anything else)
    // would skip it forever after -- the column would already exist on every
    // later run, so `addColumn` would never again report having just added
    // it. Checking "has this migration actually finished" directly makes it
    // safe to retry on every startup until it has, and never after.
    if (this.getSetting('migrated_sisu') !== 'true') {
      const orphaned = this.db.prepare('SELECT COUNT(*) AS n FROM records WHERE user_id IS NULL').get().n;
      if (orphaned > 0) {
        const sisu = this.findOrCreateUser('Sisu', { auto: true });
        this.db.prepare('UPDATE records SET user_id = ? WHERE user_id IS NULL').run(sisu.id);
        console.log(`[migrate] assigned ${orphaned} existing record(s) to "Sisu"`);
      }
      // Set even when there was nothing to backfill (a fresh install): a
      // record saved with no `user` between now and this flag being set is a
      // deliberate Unassigned submission, not a pre-migration leftover, and
      // must never be swept into Sisu by a later restart.
      this.setSetting('migrated_sisu', 'true');
    }

    // Sheet-sync used to be configured per tab; now it is one setting for the
    // whole archive (see SHEET_SETTINGS_FIELDS above). The first startup after
    // that change seeds it from Sisu's tab, whose Web App URL, Sheet URL,
    // sheet tab name and secret ('SISU', matching what sheet-sync.gs already
    // has hardcoded) are the one already-deployed, already-working
    // configuration -- everyone else's per-tab values, if they had set their
    // own, are superseded by it. A fresh install with no Sisu at all gets a
    // freshly generated secret and blank URLs, same as a brand-new tab used to.
    //
    // Found by that hardcoded secret rather than by the name "Sisu": renaming
    // is a feature this same release adds, so the tab this needs to find may
    // already have been renamed away from "Sisu" by the time this runs. The
    // secret is the one thing about it that never changes.
    if (this.getSetting('migrated_global_sheet_settings') !== 'true') {
      const sisu =
        this.db.prepare("SELECT * FROM users WHERE sheet_secret = 'SISU'").get() || this.getUserByName('Sisu');
      this.setSetting('sheet_web_app_url', sisu?.sheet_web_app_url || '');
      this.setSetting('sheet_url', sisu?.sheet_url || '');
      this.setSetting('sheet_tab_name', sisu?.sheet_tab_name || 'Sheet1');
      this.setSetting('sheet_secret', sisu?.sheet_secret || randomBytes(16).toString('hex'));
      this.setSetting('migrated_global_sheet_settings', 'true');
    }
  }

  /** Add a column to `records` unless it is already there. Returns whether it
   *  actually added one, so a caller can run one-time follow-up work only on
   *  the migration that introduces the column. */
  addColumn(name, definition) {
    const columns = this.db.prepare('PRAGMA table_info(records)').all();
    if (columns.some((column) => column.name === name)) return false;
    this.db.exec(`ALTER TABLE records ADD COLUMN ${name} ${definition}`);
    return true;
  }

  fillCompanyKeys() {
    const rows = this.db.prepare('SELECT id, company, company_key FROM records').all();
    const update = this.db.prepare('UPDATE records SET company_key = ? WHERE id = ?');
    this.db.exec('BEGIN');
    for (const row of rows) {
      const key = companyKey(row.company);
      if (key !== row.company_key) update.run(key, row.id);
    }
    this.db.exec('COMMIT');
  }

  /* --- settings ---------------------------------------------------------- */

  getSetting(key, fallback = null) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : fallback;
  }

  setSetting(key, value) {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, String(value));
  }

  /* --- sheet settings -------------------------------------------------------
     Where "Send to sheet" sends a row, and what rides along with it -- one
     setting for the whole archive (see SHEET_SETTINGS_FIELDS), not one per
     tab: every tab writes to the same Google Sheet, and Column C (Category)
     is what tells a tab's rows apart there, filled in from the tab's own name
     rather than a separate setting. */

  getSheetSettings() {
    return {
      webAppUrl: this.getSetting('sheet_web_app_url', ''),
      sheetUrl: this.getSetting('sheet_url', ''),
      sheetTabName: this.getSetting('sheet_tab_name', 'Sheet1'),
      secret: this.getSetting('sheet_secret', ''),
    };
  }

  /** Same shape as `updateUser`: whichever of `patch`'s keys are real fields
   *  get written, anything else is ignored. */
  updateSheetSettings(patch) {
    for (const [key, settingKey] of Object.entries(SHEET_SETTINGS_FIELDS)) {
      if (key in patch) this.setSetting(settingKey, patch[key]);
    }
    return this.getSheetSettings();
  }

  /* --- records ----------------------------------------------------------- */

  /**
   * `createdAt` is when the application was made, which is not always when the
   * server heard about it -- a row imported from a spreadsheet carries the date
   * it happened. It defaults to now.
   *
   * A submission arrives unsent -- reaching the sheet is a later, manual step.
   * `sent` is for the one case where that is already done before the record
   * exists: a row imported from a spreadsheet of applications already made,
   * which is where the sheet's own rows came from in the first place. Its
   * `sent_at` is the date on the row, being as close to when it reached the
   * sheet as anything here knows.
   */
  insert({
    company,
    jobTitle,
    jobUrl,
    status,
    mode,
    createdAt,
    sent = false,
    userId = null,
    profile = null,
    holdReasons = null,
  }) {
    const at = createdAt || new Date().toISOString();
    const result = this.db
      .prepare(
        `INSERT INTO records (company, company_key, job_title, job_url, status, sent_status, sent_at, mode, created_at, user_id, profile, hold_reasons)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        company,
        companyKey(company),
        jobTitle,
        jobUrl || null,
        status,
        sent ? 'sent' : 'unsent',
        sent ? at : null,
        mode,
        at,
        userId,
        profile || null,
        holdReasons && holdReasons.length ? JSON.stringify(holdReasons) : null,
      );
    return Number(result.lastInsertRowid);
  }

  /**
   * Park the submission until someone approves or rejects it.
   *
   * A document is either markup or, for a resume, the structured data the
   * template is drawn from. SQLite binds strings, so the structured form is
   * stored as JSON and restored on the way out -- markup never starts with a
   * brace, so the two cannot be confused.
   */
  saveDraft(id, { job_des, cover, resume }) {
    const store = (value) => {
      if (value === undefined || value === null || value === '') return null;
      return typeof value === 'string' ? value : JSON.stringify(value);
    };
    this.db
      .prepare('INSERT OR REPLACE INTO drafts (record_id, job_des, cover, resume) VALUES (?, ?, ?, ?)')
      .run(id, store(job_des), store(cover), store(resume));
  }

  getDraft(id) {
    const row = this.db.prepare('SELECT job_des, cover, resume FROM drafts WHERE record_id = ?').get(id);
    if (!row) return null;
    const restore = (value) => {
      if (typeof value !== 'string' || !/^s*[[{]/.test(value)) return value;
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    };
    return { job_des: restore(row.job_des), cover: restore(row.cover), resume: restore(row.resume) };
  }

  dropDraft(id) {
    this.db.prepare('DELETE FROM drafts WHERE record_id = ?').run(id);
  }

  /** Record where the documents were filed. */
  markSaved(id, { dir, files }) {
    this.db
      .prepare(
        `UPDATE records
            SET status = 'saved', dir_path = ?, job_des_path = ?, cover_path = ?, resume_path = ?,
                resume_docx_path = ?, error = NULL, decided_at = ?
          WHERE id = ?`,
      )
      .run(
        dir,
        files.job_des || null,
        files.cover || null,
        files.resume || null,
        files.resume_docx || null,
        new Date().toISOString(),
        id,
      );
    return this.get(id);
  }

  /**
   * Whether the row has reached the Google Sheet.
   *
   * The dashboard sends the row itself and calls this once the script answers
   * OK, so the answer lives with the record rather than in the browser that
   * happened to click the button -- every tab, and every later session, reads
   * the same status.
   */
  markSent(id, sent = true) {
    this.db
      .prepare('UPDATE records SET sent_status = ?, sent_at = ? WHERE id = ?')
      .run(sent ? 'sent' : 'unsent', sent ? new Date().toISOString() : null, id);
    return this.get(id);
  }

  /**
   * Whether the application itself went in on the job's site -- a third
   * question, beside `status` (the documents) and `sent_status` (the sheet).
   * Set by hand from the dashboard; nothing here can tell on its own.
   *
   * One column, not an "applied" flag and a "cancelled" flag: the two are
   * either/or, and a single value cannot hold both at once. `none` is where
   * every record starts.
   */
  setApplyStatus(id, status, { by = null, reason = null, receiptId = null } = {}) {
    if (!APPLY_STATUSES.includes(status)) throw new Error(`unknown apply status "${status}"`);
    const none = status === 'none';
    this.db
      .prepare(
        `UPDATE records SET apply_status = ?, apply_status_at = ?, applied_by = ?, apply_reason = ?, receipt_id = ?
          WHERE id = ?`,
      )
      .run(
        status,
        none ? null : new Date().toISOString(),
        status === 'applied' ? by || 'person' : null,
        none ? null : reason,
        none ? null : receiptId,
        id,
      );
    return this.get(id);
  }

  /* --- receipts ------------------------------------------------------------ */

  addApplication(app) {
    const json = (v) => JSON.stringify(Array.isArray(v) ? v : []);
    const text = (v) => (v === null || v === undefined || v === '' ? null : String(v));
    const result = this.db
      .prepare(
        `INSERT INTO applications (record_id, outcome, reason, site, adapter, url, mode, submitted_by,
           started_at, submitted_at, confirmed_at, confirmation, fields, files, screenshot_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        app.recordId,
        app.outcome,
        text(app.reason),
        text(app.site),
        text(app.adapter),
        text(app.url),
        text(app.mode),
        text(app.submittedBy),
        text(app.startedAt),
        text(app.submittedAt),
        text(app.confirmedAt),
        text(app.confirmation),
        json(app.fields),
        json(app.files),
        text(app.screenshotPath),
        new Date().toISOString(),
      );
    return this.getApplication(Number(result.lastInsertRowid));
  }

  setApplicationScreenshot(id, file) {
    this.db.prepare('UPDATE applications SET screenshot_path = ? WHERE id = ?').run(file, id);
    return this.getApplication(id);
  }

  getApplication(id) {
    const row = this.db.prepare('SELECT * FROM applications WHERE id = ?').get(id);
    return row ? { ...row, fields: JSON.parse(row.fields), files: JSON.parse(row.files) } : null;
  }

  allScreenshots() {
    return this.db.prepare('SELECT screenshot_path FROM applications WHERE screenshot_path IS NOT NULL').all().map((r) => r.screenshot_path);
  }

  /** A record's receipts, newest first. */
  applicationsFor(recordId) {
    return this.db
      .prepare('SELECT * FROM applications WHERE record_id = ? ORDER BY id DESC')
      .all(recordId)
      .map((row) => ({ ...row, fields: JSON.parse(row.fields), files: JSON.parse(row.files) }));
  }

  markRejected(id) {
    this.db
      .prepare(`UPDATE records SET status = 'rejected', decided_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), id);
    return this.get(id);
  }

  /** Keep the filed cover letter's markup, for its Word copy later. */
  setCoverSource(id, html) {
    if (!html) {
      this.db.prepare('DELETE FROM cover_sources WHERE record_id = ?').run(id);
      return;
    }
    this.db.prepare('INSERT OR REPLACE INTO cover_sources (record_id, html) VALUES (?, ?)').run(id, String(html));
  }

  getCoverSource(id) {
    return this.db.prepare('SELECT html FROM cover_sources WHERE record_id = ?').get(id)?.html ?? null;
  }

  /** Where the cover letter's Word copy was written. */
  setCoverDocx(id, file) {
    this.db.prepare('UPDATE records SET cover_docx_path = ? WHERE id = ?').run(file, id);
    return this.get(id);
  }

  markFailed(id, message) {
    this.db
      .prepare(`UPDATE records SET status = 'failed', error = ?, decided_at = ? WHERE id = ?`)
      .run(String(message).slice(0, 500), new Date().toISOString(), id);
    return this.get(id);
  }

  get(id) {
    return this.db.prepare('SELECT * FROM records WHERE id = ?').get(id) || null;
  }

  /**
   * The log.
   *
   * `limit: 0` means every row -- SQLite reads a negative LIMIT as no limit,
   * which is what the dashboard asks for: it shows the whole archive rather
   * than a page of it. `order` picks which end comes first; the dashboard
   * reads oldest-first, the way the spreadsheet these rows came from does,
   * while a caller asking the HTTP API for "the last N" wants newest-first.
   */
  list({ status, limit = 200, order = 'desc' } = {}) {
    const direction = order === 'asc' ? 'ASC' : 'DESC';
    const cap = limit > 0 ? limit : -1;
    return status
      ? this.db
          .prepare(`SELECT * FROM records WHERE status = ? ORDER BY id ${direction} LIMIT ?`)
          .all(status, cap)
      : this.db.prepare(`SELECT * FROM records ORDER BY id ${direction} LIMIT ?`).all(cap);
  }

  /**
   * The newest record for a company and job title, scoped to one tab, or
   * null.
   *
   * Matched case-insensitively on trimmed values: the same posting scraped
   * twice rarely comes back byte-identical, and a near-miss here would report
   * a job as new when it is already in the archive. Scoped by `userId` so
   * that one tab's archive never blocks another tab from seeing the same
   * posting as new -- `null` means the unassigned tab, matched against rows
   * that are themselves unassigned (`user_id IS NULL`), not against every tab.
   */
  findByJob(company, jobTitle, userId = null) {
    const userClause = userId === null ? 'user_id IS NULL' : 'user_id = ?';
    const params = [String(company), String(jobTitle)];
    if (userId !== null) params.push(userId);
    return (
      this.db
        .prepare(
          `SELECT * FROM records
             WHERE lower(trim(company)) = lower(trim(?))
               AND lower(trim(job_title)) = lower(trim(?))
               AND ${userClause}
             ORDER BY id DESC LIMIT 1`,
        )
        .get(...params) || null
    );
  }

  /**
   * Has this applicant already applied to this company?
   *
   * Company and applicant are the whole key -- deliberately not the job title.
   * A second role at a company already applied to is still that company for a
   * second time, and the rule is one application per company per person. The
   * answer is what stops a job link ever being fetched.
   *
   * Compared on `companyKey`, because the same employer does not come back
   * byte-identical from one board to the next. A blank applicant matches the records filed with no applicant (`profile IS NULL`)
   * rather than matching everybody's.
   */
  findByCompany(company, profile = null) {
    const applicant = String(profile || '').trim();
    const clause = applicant ? 'lower(trim(profile)) = lower(trim(?))' : 'profile IS NULL';
    const params = [companyKey(company)];
    if (applicant) params.push(applicant);
    return (
      this.db
        .prepare(
          `SELECT * FROM records
             WHERE company_key = ?
               AND ${clause}
             ORDER BY id DESC LIMIT 1`,
        )
        .get(...params) || null
    );
  }

  /**
   * Does any record already point at this folder?
   *
   * Asked before a new submission is given one. Free on disk is not enough:
   * the archive gets pruned, by the dashboard's delete and by hand, so a name
   * can be gone from disk while a record still claims it. Handing that name to
   * a second submission files the new documents at the old record's path, and
   * the old record then shows the new one's resume.
   */
  dirPathTaken(dir) {
    return Boolean(this.db.prepare('SELECT 1 FROM records WHERE dir_path = ? LIMIT 1').get(String(dir)));
  }

  /** Remove one record and its held draft. Returns the row that was removed. */
  remove(id) {
    const record = this.get(id);
    if (!record) return null;
    this.db.prepare('DELETE FROM drafts WHERE record_id = ?').run(id);
    this.db.prepare('DELETE FROM cover_sources WHERE record_id = ?').run(id);
    this.db.prepare('DELETE FROM applications WHERE record_id = ?').run(id);
    this.db.prepare('DELETE FROM records WHERE id = ?').run(id);
    return record;
  }

  /** Clear the log. Returns every row that was removed, so its files can go too. */
  removeAll() {
    const records = this.db.prepare('SELECT * FROM records').all();
    this.db.exec('DELETE FROM drafts; DELETE FROM cover_sources; DELETE FROM applications; DELETE FROM records;');
    return records;
  }

  counts() {
    const rows = this.db.prepare('SELECT status, COUNT(*) AS n FROM records GROUP BY status').all();
    const counts = { total: 0, pending: 0, saved: 0, rejected: 0, failed: 0 };
    for (const row of rows) {
      counts[row.status] = Number(row.n);
      counts.total += Number(row.n);
    }
    return counts;
  }

  /* --- runs ---------------------------------------------------------------
     BidBot's run history, as the extension sends it. */

  /**
   * Keep one run history entry. Sent again -- an outbox retried after a send
   * whose answer was lost -- it replaces the copy already here.
   */
  saveRun(entry) {
    const iso = (ms) => (Number.isFinite(Number(ms)) && ms ? new Date(Number(ms)).toISOString() : null);
    this.db
      .prepare(
        `INSERT INTO runs (id, kind, plan_name, outcome, started_at, ended_at, data, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, plan_name = excluded.plan_name,
           outcome = excluded.outcome, started_at = excluded.started_at, ended_at = excluded.ended_at,
           data = excluded.data, received_at = excluded.received_at`,
      )
      .run(
        String(entry.id),
        String(entry.kind || 'plan'),
        entry.planName ? String(entry.planName) : null,
        String(entry.outcome || 'done'),
        iso(entry.startedAt) || new Date().toISOString(),
        iso(entry.endedAt),
        JSON.stringify(entry),
        new Date().toISOString(),
      );
    return this.getRun(entry.id);
  }

  getRun(id) {
    const row = this.db.prepare('SELECT data FROM runs WHERE id = ?').get(String(id));
    return row ? JSON.parse(row.data) : null;
  }

  /** Newest first. */
  listRuns({ limit = 200 } = {}) {
    return this.db
      .prepare('SELECT data FROM runs ORDER BY started_at DESC, received_at DESC LIMIT ?')
      .all(Math.max(1, Math.min(Number(limit) || 200, 1000)))
      .map((row) => JSON.parse(row.data));
  }

  /* --- users --------------------------------------------------------------
     One row per country this archive tracks -- what the dashboard shows as a
     tab. `findOrCreateUser` is what lets a bare name on an incoming
     submission attribute itself: the extension only ever sends a name, never
     a tab id, and never has to create the tab first. */

  listUsers() {
    return this.db.prepare('SELECT * FROM users ORDER BY id ASC').all();
  }

  getUser(id) {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
  }

  /** The `name` column is COLLATE NOCASE, so this already ignores case; only
   *  the trim needs doing here. */
  getUserByName(name) {
    const trimmed = String(name || '').trim();
    return trimmed ? this.db.prepare('SELECT * FROM users WHERE name = ?').get(trimmed) || null : null;
  }

  createUser(name, { auto = true } = {}) {
    const trimmed = String(name || '').trim();
    if (!trimmed) throw new Error('a tab needs a name');
    const result = this.db
      .prepare(
        `INSERT INTO users (name, auto, sheet_applicant, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(trimmed, auto ? 1 : 0, trimmed, new Date().toISOString());
    return this.getUser(Number(result.lastInsertRowid));
  }

  /**
   * Like `createUser`, but an existing name is not an error -- it is the same
   * tab, found instead of made. A live submission or a CSV row only ever
   * names a country; whether that country's tab already exists is not its
   * concern.
   */
  findOrCreateUser(name, opts = {}) {
    const existing = this.getUserByName(name);
    if (existing) return existing;
    try {
      return this.createUser(name, opts);
    } catch (err) {
      // Lost a race with another request naming the same brand-new tab in the
      // same instant. node:sqlite is synchronous and Node is single-threaded,
      // so within this one process the check-then-insert above cannot
      // actually interleave -- this only fires against a second *process*
      // sharing the file. Re-read rather than fail either way.
      const retry = this.getUserByName(name);
      if (retry) return retry;
      throw err;
    }
  }

  /** Applies whichever of `patch`'s keys are real user fields; anything else
   *  in `patch` is ignored rather than erroring, so a caller can pass a whole
   *  request body through without pre-filtering it. */
  updateUser(id, patch) {
    const sets = [];
    const values = [];
    for (const [key, column] of Object.entries(USER_PATCH_FIELDS)) {
      if (!(key in patch)) continue;
      sets.push(`${column} = ?`);
      values.push(key === 'auto' ? (patch[key] ? 1 : 0) : String(patch[key] ?? ''));
    }
    if (sets.length) {
      this.db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    }
    return this.getUser(id);
  }

  /** How many records still point at this tab -- pending ones included, since
   *  they are already rows in `records` (just not yet filed). What a delete
   *  is blocked on. */
  countRecordsForUser(id) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM records WHERE user_id = ?').get(id).n;
  }

  /**
   * Remove a tab outright. Callers are expected to have already checked
   * `countRecordsForUser(id) === 0` -- this does not itself touch `records`,
   * so deleting a tab that still has some would silently orphan them with a
   * `user_id` pointing at a row that no longer exists.
   */
  deleteUser(id) {
    this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
  }

  close() {
    this.db.close();
  }
}
