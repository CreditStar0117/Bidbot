import fs from 'node:fs';
import os from 'node:os';
import cors from 'cors';
import express from 'express';
import { config, corsOrigins } from './config.js';
import { APPLY_STATUSES, Store } from './db.js';
import { excerpt } from './html.js';
import { resumeHtml } from './resumeTemplate.js';
import { FILED_KINDS, removeFiles, storeSubmission } from './storage.js';
import { resumeDocx } from './docx.js';
import path from 'node:path';

const store = new Store(config.dbFile);

const app = express();
app.use(cors({ origin: corsOrigins }));
app.use(express.json({ limit: config.bodyLimit }));

/* --- live updates ----------------------------------------------------------
   Server-Sent Events: the table is append-mostly and the browser reconnects on
   its own, so a socket library would be more machinery than the job needs. */

const clients = new Set();

const send = (res, event, data) => {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};

const broadcast = (event, data) => {
  for (const client of clients) {
    try {
      send(client, event, data);
    } catch {
      clients.delete(client);
    }
  }
};

app.get('/api/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  clients.add(res);

  // Open with the current state so a fresh tab paints immediately.
  send(res, 'snapshot', snapshot());

  const beat = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(beat);
    clients.delete(res);
  });
});

// The whole archive, oldest first: the dashboard shows every row rather than
// a page of them, so a cap here would silently hide the difference between
// "that is all of it" and "that is the first 200".
const snapshot = () => ({
  dataRoot: config.dataRoot,
  counts: store.counts(),
  users: store.listUsers().map(userJson),
  records: store.list({ limit: 0, order: 'asc' }),
  sheetSettings: store.getSheetSettings(),
  runs: store.listRuns({ limit: 200 }),
});

const pushRecord = (record) => {
  broadcast('record', { record, counts: store.counts() });
};

const pushRemoved = (ids, files) => {
  broadcast('removed', { ids, files, counts: store.counts() });
};

/** Paths a record points at, in the archive -- the .docx among them, so that
    deleting a record takes every file it made with it. */
const filesOf = (record) =>
  [...FILED_KINDS.map((kind) => record[`${kind}_path`]), record.cover_docx_path].filter(Boolean);

/* --- ingest ---------------------------------------------------------------- */

/**
 * When the application was made, as a local Date, or null if it was not sent.
 *
 * `YYYY-MM-DD` is read as that calendar day where the server runs: the archive
 * is browsed by local day, so reading a bare date as UTC would file an evening
 * application under the day before. A full timestamp is taken as it comes.
 */
function submittedDate(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Render and file one submission, updating the record either way. */
async function fileSubmission(id, { company, jobTitle, jobUrl, documents, date }) {
  try {
    // The folder this record already owns, or null if it has never been filed.
    //
    // One company can reach the archive several times in a day -- several roles
    // at once, or the same posting generated again, which the collector no
    // longer filters out -- and `{date}/{company}/` holds one set of documents.
    // A record being filed for the first time therefore needs a folder nothing
    // else owns: landing on another submission's, it would be given the PDFs
    // already sitting there and the resume just written would be dropped.
    // Re-filing a record that has a folder is the opposite case and reuses it.
    const stored = await storeSubmission({
      root: config.dataRoot,
      company,
      jobTitle,
      jobUrl,
      documents,
      date,
      dir: store.get(id)?.dir_path || null,
      // A folder standing empty is not the same as a folder going spare: the
      // record that emptied it may still be in the log, pointing at it.
      isTaken: (candidate) => store.dirPathTaken(candidate),
    });
    store.dropDraft(id);
    // Kept for the cover letter's Word copy, built when a form first asks.
    store.setCoverSource(id, documents.cover || null);
    const record = store.markSaved(id, stored);
    console.log(`[saved] #${id} ${company} — ${jobTitle} -> ${stored.dir || 'nothing to file'}`);
    pushRecord(record);
    return { ok: true, record };
  } catch (error) {
    const record = store.markFailed(id, error.message);
    console.error(`[failed] #${id} ${error.message}`);
    pushRecord(record);
    return { ok: false, record, error: error.message };
  }
}

/** What a caller is told about the record that made a posting a duplicate. */
const existingRecord = (record) => ({
  id: record.id,
  company: record.company,
  job_title: record.job_title,
  job_url: record.job_url,
  status: record.status,
  dir_path: record.dir_path,
  created_at: record.created_at,
});

app.post('/save-data', async (req, res) => {
  const body = req.body || {};
  const company = String(body.company || '').trim();
  const jobTitle = String(body.job_title || '').trim();
  const jobUrl = String(body.job_url || '').trim();
  const documents = {
    job_des: body.job_des || '',
    // `coverletter` is what the sender calls it; `cover` is the older name for the
    // same field, and what the archive and the dashboard call it throughout.
    cover: body.coverletter || body.cover || '',
    resume: body.resume || '',
  };

  if (!company || !jobTitle) {
    return res.status(400).json({ ok: false, error: 'company and job_title are required' });
  }

  // Optional: when the application was actually made. It dates the record and
  // picks the archive folder, so a backfilled row lands under the day it
  // happened rather than the day it was imported.
  const date = submittedDate(body.date);
  if (body.date && !date) {
    return res.status(400).json({ ok: false, error: 'date must be YYYY-MM-DD or an ISO timestamp' });
  }

  // Optional: the row is already in the Google Sheet. The CSV importer sends
  // this, because a spreadsheet of applications already made *is* the sheet --
  // filing those as unsent would invite a click that appends a duplicate. A
  // live submission sends nothing here and lands unsent.
  const sent = /^(1|true|yes|sent)$/i.test(String(body.sent ?? ''));

  // Who this application belongs to. A name is enough to land in that tab,
  // whether or not anyone has created it from the dashboard yet -- naming a
  // tab that does not exist yet makes it. Nothing here (a CSV import that
  // forgot to tag a row, an un-updated extension) leaves the record
  // unassigned rather than guessing, and an unassigned submission always
  // waits for a human -- there is no tab whose Automatic preference could
  // apply to it.
  // Who applied. Stored on the record so `/get-item` has something to match
  // the next run's candidates against -- without it every company reads as new
  // and the same employer is applied to over and over.
  const applicant = String(body.profile || '').trim();

  // Optional: refuse this if the applicant already has the company. The check
  // a sender makes first can be minutes old by now -- generating takes that
  // long, and something else may have saved in the meantime -- so a live
  // sender asks for it again here, where nothing can come between the check
  // and the insert below. A CSV import does not: it is a log of applications
  // already made, and two roles at one employer are both true.
  const existing = body.unique ? store.findByCompany(company, applicant) : null;
  if (existing) {
    console.log(`[duplicate] ${company} — ${jobTitle} (already #${existing.id})`);
    return res.status(409).json({
      ok: false,
      duplicate: true,
      error: `already applied to ${existing.company}`,
      record: existingRecord(existing),
    });
  }

  // Optional: BidBot held this for a person to look at -- an answer that failed
  // its profile's quality rules twice. A held submission waits in the review
  // queue whatever its tab's Automatic setting, with the reasons shown there.
  // Nothing here leaves the request as it always was.
  const hold = body.hold === true || /^(1|true|yes)$/i.test(String(body.hold ?? ''));
  const holdReasons = hold && Array.isArray(body.holdReasons)
    ? body.holdReasons.map((reason) => String(reason ?? '').trim()).filter(Boolean).slice(0, 50)
    : [];

  const userName = String(body.user || '').trim();
  const user = userName ? store.findOrCreateUser(userName, { auto: config.autoByDefault }) : null;
  // A brand-new tab made in passing here still needs telling to every open
  // dashboard, the same as one made from the "+" button -- otherwise a CSV
  // import that names a tab nobody has created yet files rows into a tab
  // that never appears in the strip until the page is reloaded.
  if (user) pushUser(user);
  const auto = user && !hold ? Boolean(user.auto) : false;

  // A submission may carry no documents at all. A row imported from a
  // spreadsheet of applications already made is a note about a posting with
  // nothing to render -- it is logged like any other, there is simply nothing
  // to file and no folder is made for it.
  const mode = auto ? 'auto' : 'check';
  const id = store.insert({
    company,
    jobTitle,
    jobUrl,
    userId: user ? user.id : null,
    status: auto ? 'saving' : 'pending',
    mode,
    createdAt: date ? date.toISOString() : undefined,
    sent,
    profile: applicant,
    holdReasons: hold ? holdReasons : null,
  });

  if (!auto) {
    // Human check: hold the markup and let the dashboard decide.
    // The date is not parked with the draft: it is already on the record, and
    // that is what approving reads it back from.
    store.saveDraft(id, documents);
    const record = store.get(id);
    pushRecord(record);
    console.log(`[${hold ? 'held' : 'queued'}] #${id} ${company} — ${jobTitle}${holdReasons.length ? ` (${holdReasons.join('; ')})` : ''}`);
    return res.status(202).json({ ok: true, id, mode: 'check', status: 'pending', record });
  }

  // Hold the markup until it is safely on disk: a render that fails can then be
  // retried from the dashboard instead of losing what was sent.
  store.saveDraft(id, documents);
  const result = await fileSubmission(id, { company, jobTitle, jobUrl, documents, date });
  return res.status(result.ok ? 201 : 500).json({
    ok: result.ok,
    id,
    mode: 'auto',
    status: result.record.status,
    sent_status: result.record.sent_status,
    dir: result.record.dir_path,
    files: FILED_KINDS.reduce((files, kind) => {
      if (result.record[`${kind}_path`]) files[kind] = result.record[`${kind}_path`];
      return files;
    }, {}),
    error: result.error,
  });
});

/**
 * Has this posting already been taken?
 *
 *   POST /get-item  { company, job_title, user }
 *     -> { code: 200, msg: 'already exist' }
 *     -> { code: 401, msg: 'not exist' }
 *
 * The verdict is the `code` in the body; the HTTP status stays 200 so a caller
 * reads one place for the answer and never has to treat a normal "no" as a
 * transport failure. `record` rides along for callers that want to know what
 * was found -- a rejected posting is still a posting that was seen before.
 *
 * `profile` names the applicant, and with the company it is the whole key:
 * one application per company per person. Asked before the extension opens a
 * job link, so a company already applied to costs nothing at all -- no page
 * load, no generation. Deliberately not matched on `job_title`, because a
 * second role at the same employer is still that employer for a second time.
 *
 * A blank applicant matches the records filed with no applicant rather than
 * everybody's. `user` is still accepted and still files the record under that
 * tab, but it no longer narrows this answer.
 */
app.post('/get-item', (req, res) => {
  const company = String(req.body?.company || '').trim();
  const jobTitle = String(req.body?.job_title || '').trim();
  const applicant = String(req.body?.profile || '').trim();

  if (!company || !jobTitle) {
    return res.status(400).json({ code: 400, msg: 'company and job_title are required' });
  }

  const record = store.findByCompany(company, applicant);
  if (!record) return res.json({ code: 401, msg: 'not exist' });

  return res.json({ code: 200, msg: 'already exist', record: existingRecord(record) });
});

/**
 * The resume page the PDF is drawn from, as HTML.
 *
 *   POST /api/resume/preview  { SUMMARY, SKILLS, EXPERIENCE }
 *
 * Same input the resume field of /save-data takes. Useful for checking the
 * wording in a browser, and for printing the page directly if you want the
 * browser's own rendering rather than the PDF.
 */
app.post('/api/resume/preview', (req, res) => {
  res.type('html').send(resumeHtml(req.body || {}));
});

/* --- review ---------------------------------------------------------------- */

app.post('/api/records/:id/approve', async (req, res) => {
  const id = Number(req.params.id);
  const record = store.get(id);
  if (!record) return res.status(404).json({ ok: false, error: 'No such record' });
  if (record.status !== 'pending' && record.status !== 'failed') {
    return res.status(409).json({ ok: false, error: `Record is already ${record.status}` });
  }
  const draft = store.getDraft(id);
  if (!draft) return res.status(410).json({ ok: false, error: 'The submitted documents are no longer held' });

  const result = await fileSubmission(id, {
    company: record.company,
    jobTitle: record.job_title,
    jobUrl: record.job_url,
    documents: draft,
    // The day the application was made, which for an imported row is not today.
    date: submittedDate(record.created_at),
  });
  res.status(result.ok ? 200 : 500).json(result);
});

app.post('/api/records/:id/reject', (req, res) => {
  const id = Number(req.params.id);
  const record = store.get(id);
  if (!record) return res.status(404).json({ ok: false, error: 'No such record' });
  store.dropDraft(id);
  const updated = store.markRejected(id);
  pushRecord(updated);
  res.json({ ok: true, record: updated });
});

/* --- sheet status ------------------------------------------------------------
   Every record starts unsent. The dashboard is what talks to the Apps Script
   Web App -- the server never does -- so it reports back here once a send comes
   back OK, and the record carries the answer from then on. */

app.post('/api/records/:id/sent', (req, res) => {
  const id = Number(req.params.id);
  if (!store.get(id)) return res.status(404).json({ ok: false, error: 'No such record' });

  // `{ sent: false }` puts a row back to unsent, for a row that has to go again.
  const sent = req.body?.sent !== false;
  const record = store.markSent(id, sent);
  pushRecord(record);
  console.log(`[${sent ? 'sent' : 'unsent'}] #${id} ${record.company}`);
  res.json({ ok: true, record });
});

/* --- apply status ------------------------------------------------------------
   Whether the human applied for the job or cancelled it -- one or the other,
   set from the dashboard's Apply and Cancel buttons and kept on the record, so
   every open dashboard sees the same. `none` is accepted too, for putting a
   row back to untouched by hand; the dashboard never sends it. */

app.post('/api/records/:id/apply-status', (req, res) => {
  const id = Number(req.params.id);
  if (!store.get(id)) return res.status(404).json({ ok: false, error: 'No such record' });

  const status = String(req.body?.status || '');
  if (!APPLY_STATUSES.includes(status)) {
    return res.status(400).json({ ok: false, error: `status must be one of ${APPLY_STATUSES.join(', ')}` });
  }
  const record = store.setApplyStatus(id, status);
  pushRecord(record);
  console.log(`[${status}] #${id} ${record.company}`);
  res.json({ ok: true, record });
});

/* --- receipts ----------------------------------------------------------------
   What BidBot did with a record's application (automate-bid-bot, design
   decision 15).

     POST /api/applications              one outcome, with its fields, files and screenshot
     GET  /api/records/:id/applications  a record's receipts, newest first
     GET  /api/applications/:id          one receipt
     GET  /api/applications/:id/screenshot   the confirmation, as BidBot saw it
     GET  /api/applications/:id/view     the receipt as a page, for the dashboard

   A confirmed application marks the record applied, by BidBot or by the
   person (after Approve, or by hand); the site's own "already applied"
   marks it applied by the person; a closed posting cancels it with the
   reason "closed". Needs-you and unconfirmed outcomes change nothing on the
   record: they are kept so a site's failures can be counted. */

const APPLICATION_OUTCOMES = ['confirmed', 'needs-you', 'not-confirmed', 'already-applied', 'closed'];
const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;

const receiptText = (v, max = 2000) => (v === null || v === undefined ? null : String(v).slice(0, max));

function receiptFields(list) {
  return (Array.isArray(list) ? list : []).slice(0, 300).map((f) => ({
    question: receiptText(f?.question, 500) || '',
    answer: receiptText(f?.answer, 4000) ?? '',
    source: receiptText(f?.source, 40),
    ...(f?.required !== undefined ? { required: !!f.required } : {}),
    ...(f?.kept !== undefined ? { kept: f.kept !== false } : {}),
  }));
}

function receiptFiles(list) {
  return (Array.isArray(list) ? list : []).slice(0, 20).map((f) => ({
    name: receiptText(f?.name, 300) || '',
    type: receiptText(f?.type, 120),
    which: receiptText(f?.which, 20),
  }));
}

/** The confirmation's screenshot: in the record's folder, else under receipts/. */
function saveScreenshot(record, applicationId, dataUrl) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  const bytes = Buffer.from(m[1], 'base64');
  if (!bytes.length || bytes.length > MAX_SCREENSHOT_BYTES) return null;
  const dir = record.dir_path && fs.existsSync(record.dir_path) ? record.dir_path : path.join(config.dataRoot, 'receipts');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, record.dir_path ? `application-${applicationId}.png` : `${record.id}-${applicationId}.png`);
  fs.writeFileSync(file, bytes);
  return file;
}

app.post('/api/applications', (req, res) => {
  const body = req.body || {};
  const recordId = Number(body.record_id);
  const record = Number.isInteger(recordId) ? store.get(recordId) : null;
  if (!record) return res.status(404).json({ ok: false, error: 'No such record' });
  const outcome = String(body.outcome || '');
  if (!APPLICATION_OUTCOMES.includes(outcome)) {
    return res.status(400).json({ ok: false, error: `outcome must be one of ${APPLICATION_OUTCOMES.join(', ')}` });
  }
  const submittedBy = ['bidbot', 'person'].includes(body.submitted_by) ? body.submitted_by : null;

  let application = store.addApplication({
    recordId,
    outcome,
    reason: receiptText(body.reason),
    site: receiptText(body.site, 300),
    adapter: receiptText(body.adapter, 60),
    url: receiptText(body.url),
    mode: receiptText(body.mode, 20),
    submittedBy,
    startedAt: receiptText(body.started_at, 40),
    submittedAt: receiptText(body.submitted_at, 40),
    confirmedAt: receiptText(body.confirmed_at, 40),
    confirmation: receiptText(body.confirmation, 500),
    fields: receiptFields(body.fields),
    files: receiptFiles(body.files),
  });
  try {
    const shot = body.screenshot ? saveScreenshot(record, application.id, body.screenshot) : null;
    if (shot) application = store.setApplicationScreenshot(application.id, shot);
  } catch (err) {
    console.warn(`[receipt] #${recordId}: the screenshot could not be kept: ${err.message}`);
  }

  let updated = record;
  if (outcome === 'confirmed') {
    updated = store.setApplyStatus(recordId, 'applied', { by: submittedBy || 'bidbot', receiptId: application.id });
  } else if (outcome === 'already-applied') {
    updated = store.setApplyStatus(recordId, 'applied', { by: 'person', reason: application.reason, receiptId: application.id });
  } else if (outcome === 'closed') {
    updated = store.setApplyStatus(recordId, 'cancelled', { reason: 'closed', receiptId: application.id });
  }
  if (updated !== record) pushRecord(updated);
  console.log(`[receipt] #${recordId} ${record.company}: ${outcome}${application.reason ? ` — ${application.reason}` : ''}`);
  res.status(201).json({ ok: true, application, record: updated });
});

app.get('/api/records/:id/applications', (req, res) => {
  const record = store.get(Number(req.params.id));
  if (!record) return res.status(404).json({ ok: false, error: 'No such record' });
  res.json({ ok: true, applications: store.applicationsFor(record.id) });
});

app.get('/api/applications/:id', (req, res) => {
  const application = store.getApplication(Number(req.params.id));
  if (!application) return res.status(404).json({ ok: false, error: 'No such receipt' });
  res.json({ ok: true, application });
});

app.get('/api/applications/:id/screenshot', (req, res) => {
  const application = store.getApplication(Number(req.params.id));
  if (!application?.screenshot_path || !fs.existsSync(application.screenshot_path)) {
    return res.status(404).json({ ok: false, error: 'No screenshot' });
  }
  res.type('png').sendFile(path.resolve(application.screenshot_path));
});

const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const SOURCE_NAMES = {
  details: 'your details',
  stored: 'a stored answer',
  derived: 'the master resume',
  option: 'matched to an option',
  generated: 'generated',
  person: 'you, in Needs you',
  record: "the record's documents",
};

app.get('/api/applications/:id/view', (req, res) => {
  const a = store.getApplication(Number(req.params.id));
  if (!a) return res.status(404).type('text').send('No such receipt');
  const record = store.get(a.record_id);
  const who = a.submitted_by === 'person' ? 'you' : a.submitted_by === 'bidbot' ? 'BidBot' : '—';
  const rows = a.fields
    .map((f) => `<tr><td>${escapeHtml(f.question)}</td><td>${escapeHtml(f.answer)}</td><td>${escapeHtml(SOURCE_NAMES[f.source] || f.source || '')}</td></tr>`)
    .join('');
  res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Receipt #${a.id}</title>
<style>body{font:14px/1.5 system-ui,sans-serif;margin:24px;max-width:960px;color:#1f2937}h1{font-size:20px}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #e5e7eb;padding:6px 8px;text-align:left;vertical-align:top}
dt{font-weight:600}dd{margin:0 0 6px}img{max-width:100%;border:1px solid #e5e7eb;margin-top:12px}</style></head><body>
<h1>${escapeHtml(record?.company || '')} — ${escapeHtml(record?.job_title || '')}</h1>
<dl>
<dt>Outcome</dt><dd>${escapeHtml(a.outcome)}${a.reason ? ` — ${escapeHtml(a.reason)}` : ''}</dd>
<dt>Submitted by</dt><dd>${escapeHtml(who)}${a.mode ? ` (${escapeHtml(a.mode)})` : ''}</dd>
<dt>Site</dt><dd>${escapeHtml(a.site || '')}${a.url ? ` · <a href="${escapeHtml(a.url)}">${escapeHtml(a.url)}</a>` : ''}</dd>
<dt>Started · submitted · confirmed</dt><dd>${escapeHtml(a.started_at || '—')} · ${escapeHtml(a.submitted_at || '—')} · ${escapeHtml(a.confirmed_at || '—')}</dd>
${a.confirmation ? `<dt>Confirmation</dt><dd>${escapeHtml(a.confirmation)}</dd>` : ''}
<dt>Files</dt><dd>${a.files.map((f) => escapeHtml(f.name)).join(', ') || '—'}</dd>
</dl>
<table><thead><tr><th>Question</th><th>Answer</th><th>From</th></tr></thead><tbody>${rows}</tbody></table>
${a.screenshot_path ? `<img src="/api/applications/${a.id}/screenshot" alt="The confirmation as BidBot saw it">` : ''}
</body></html>`);
});

/* --- users --------------------------------------------------------------------
   One row per tab the archive tracks -- a country a human is applying from,
   shown in the dashboard as a tab, each with its own Automatic/Human-check
   preference and its own Profile (D) value. Broadcasting every create/update
   as its own SSE event, the same way a record change is, is what keeps two
   open dashboards from disagreeing about a tab's settings until one of them
   happens to refetch. Sheet-sync's Web App URL, Sheet URL, Sheet tab name and
   secret are not here -- they are one setting for the whole archive, below. */

const userJson = (user) => ({
  id: user.id,
  name: user.name,
  auto: Boolean(user.auto),
  created_at: user.created_at,
  sheet: {
    applicant: user.sheet_applicant,
  },
});

const pushUser = (user) => broadcast('user', { user: userJson(user) });

app.get('/api/users', (_req, res) => {
  res.json({ users: store.listUsers().map(userJson) });
});

app.post('/api/users', (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ ok: false, error: 'name is required' });

  // A human typing a name into the "+" tab is almost certainly a typo'd dupe
  // if it already exists -- unlike a live submission naming a tab, which
  // treats the same collision as the normal, expected case (findOrCreateUser).
  if (store.getUserByName(name)) {
    return res.status(409).json({ ok: false, error: `A tab named "${name}" already exists` });
  }

  const user = store.createUser(name, { auto: config.autoByDefault });
  pushUser(user);
  console.log(`[tab] created "${user.name}"`);
  res.status(201).json({ ok: true, user: userJson(user) });
});

app.patch('/api/users/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!store.getUser(id)) return res.status(404).json({ ok: false, error: 'No such tab' });

  const body = req.body || {};
  const patch = {};

  // A rename gets the same collision check tab creation does -- a human
  // renaming Alex to an existing tab's name is almost certainly a mistake,
  // not a request to merge the two.
  if ('name' in body) {
    const name = String(body.name || '').trim();
    if (!name) return res.status(400).json({ ok: false, error: 'name cannot be blank' });
    const collision = store.getUserByName(name);
    if (collision && collision.id !== id) {
      return res.status(409).json({ ok: false, error: `A tab named "${name}" already exists` });
    }
    patch.name = name;
  }

  if ('auto' in body) patch.auto = Boolean(body.auto);
  if ('applicant' in body) patch.applicant = body.applicant;

  const user = store.updateUser(id, patch);
  pushUser(user);
  res.json({ ok: true, user: userJson(user) });
});

/**
 * A tab can only be deleted once nothing is attributed to it. There is no
 * "move these elsewhere" step to fall back on -- Unassigned is not a tab a
 * human can browse to sort them from -- so the safe rule is: the human deletes
 * (or reassigns, once that exists) the applications first, with the delete
 * and delete-selected controls the table already has, and only then can the
 * now-empty tab go.
 */
app.delete('/api/users/:id', (req, res) => {
  const id = Number(req.params.id);
  const user = store.getUser(id);
  if (!user) return res.status(404).json({ ok: false, error: 'No such tab' });

  const count = store.countRecordsForUser(id);
  if (count > 0) {
    return res.status(409).json({
      ok: false,
      error: `${count} application${count === 1 ? '' : 's'} still on this tab — delete them first`,
    });
  }

  store.deleteUser(id);
  broadcast('user_removed', { id });
  console.log(`[tab] deleted "${user.name}"`);
  res.json({ ok: true, id });
});

/* --- sheet settings -------------------------------------------------------
   Where every tab's "Send to sheet" sends a row -- one Web App URL, one
   Google Sheet, one sheet tab name and one secret for the whole archive, not
   a set per tab. Broadcast the same way a user update is, so two open
   dashboards -- on different tabs or the same one -- never disagree about
   where a row just sent actually went. */

const pushSheetSettings = () => broadcast('sheet_settings', { sheetSettings: store.getSheetSettings() });

app.get('/api/sheet-settings', (_req, res) => {
  res.json({ sheetSettings: store.getSheetSettings() });
});

app.patch('/api/sheet-settings', (req, res) => {
  const body = req.body || {};
  const patch = {};
  // `secret` is not on any form -- the dashboard only ever shows it baked into
  // a generated script -- but is still accepted here the way a user's own
  // secret always has been, for the rare direct fix (recovering the one this
  // archive already has a live deployment tied to, say).
  for (const key of ['webAppUrl', 'sheetUrl', 'sheetTabName', 'secret']) {
    if (key in body) patch[key] = body[key];
  }
  const sheetSettings = store.updateSheetSettings(patch);
  pushSheetSettings();
  res.json({ ok: true, sheetSettings });
});

/* --- deleting ---------------------------------------------------------------
   Two scopes -- one record, or the whole log -- and each can take the stored
   PDFs with it or leave them on disk. Deleting files is opt-in per request
   rather than implied, because the record is a note and the PDF is the work. */

const wantsFiles = (req) => /^(1|true|yes)$/i.test(String(req.query.files ?? req.body?.files ?? ''));

app.delete('/api/records/:id', async (req, res) => {
  const id = Number(req.params.id);
  const shots = store.applicationsFor(id).map((a) => a.screenshot_path).filter(Boolean);
  const record = store.remove(id);
  if (!record) return res.status(404).json({ ok: false, error: 'No such record' });

  const removed = wantsFiles(req) ? await removeFiles([...filesOf(record), ...shots], config.dataRoot) : [];
  console.log(`[deleted] #${id} ${record.company}${removed.length ? ` and ${removed.length} file(s)` : ''}`);
  pushRemoved([id], removed.length);
  res.json({ ok: true, ids: [id], filesRemoved: removed.length });
});

app.delete('/api/records', async (req, res) => {
  const shots = store.allScreenshots();
  const records = store.removeAll();
  if (records.length === 0) return res.json({ ok: true, ids: [], filesRemoved: 0 });

  let removed = [];
  if (wantsFiles(req)) {
    for (const record of records) removed = removed.concat(await removeFiles(filesOf(record), config.dataRoot));
    removed = removed.concat(await removeFiles(shots, config.dataRoot));
  }
  const ids = records.map((record) => record.id);
  console.log(`[deleted] ${ids.length} record(s)${removed.length ? ` and ${removed.length} file(s)` : ''}`);
  pushRemoved(ids, removed.length);
  res.json({ ok: true, ids, filesRemoved: removed.length });
});

/* --- reading --------------------------------------------------------------- */

app.get('/api/health', (_req, res) =>
  res.json({ ok: true, dataRoot: config.dataRoot, uptimeSec: Math.round(process.uptime()) }));

app.get('/api/state', (_req, res) => res.json(snapshot()));

/**
 * BidBot's run history.
 *
 *   POST /api/runs  { entry }   one entry as the extension recorded it
 *   GET  /api/runs?limit=N      newest first
 *
 * An entry the extension could not send waits there and comes with a later
 * one, so the same entry may arrive twice: it replaces the copy kept.
 */
app.post('/api/runs', (req, res) => {
  const entry = req.body?.entry;
  if (!entry || typeof entry !== 'object' || !entry.id || !Array.isArray(entry.pairs ?? [])) {
    return res.status(400).json({ ok: false, error: 'entry with an id is required' });
  }
  const run = store.saveRun(entry);
  broadcast('run', { run });
  return res.json({ ok: true, id: run.id });
});

app.get('/api/runs', (req, res) => res.json({ ok: true, runs: store.listRuns({ limit: req.query.limit }) }));

app.get('/api/records', (req, res) => {
  // `limit=0` or `limit=all` is the whole log; anything else caps at that many.
  const asked = String(req.query.limit ?? '');
  const limit = /^(0|all)$/i.test(asked) ? 0 : Number(asked) || 200;
  res.json({ records: store.list({ status: req.query.status, limit, order: req.query.order }) });
});

app.get('/api/records/:id', (req, res) => {
  const record = store.get(Number(req.params.id));
  if (!record) return res.status(404).json({ ok: false, error: 'No such record' });
  const draft = store.getDraft(record.id);
  res.json({
    record,
    // Preview text only -- the dashboard shows what is about to be filed, not
    // the raw markup.
    preview: draft
      ? { job_des: excerpt(draft.job_des), cover: excerpt(draft.cover), resume: excerpt(draft.resume) }
      : null,
  });
});

/** Open a filed PDF straight from the archive. */
app.get('/api/records/:id/file/:kind', (req, res) => {
  const record = store.get(Number(req.params.id));
  if (!record) return res.status(404).json({ ok: false, error: 'No such record' });
  if (!FILED_KINDS.includes(req.params.kind)) {
    return res.status(400).json({ ok: false, error: 'Unknown document' });
  }

  const file = record[`${req.params.kind}_path`];
  if (!file || !fs.existsSync(file)) return res.status(404).json({ ok: false, error: 'No such file' });

  const name = file.split(/[\\/]/).pop();
  // Not every document is a PDF: the resume is also filed as a .docx, and an
  // older archive may hold the resume as the page itself.
  const type = /\.html?$/i.test(name)
    ? 'text/html; charset=utf-8'
    : /\.docx$/i.test(name)
      ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      : 'application/pdf';
  res.setHeader('Content-Type', type);
  // A .docx is downloaded rather than displayed; the browser has no view for it.
  const disposition = /\.docx$/i.test(name) ? 'attachment' : 'inline';
  res.setHeader('Content-Disposition', `${disposition}; filename="${encodeURIComponent(name)}"`);
  fs.createReadStream(file).pipe(res);
});

/* --- files for an application form ---------------------------------------------
   GET /api/records/:id/files/{resume|cover}.{pdf|docx}

   What BidBot uploads into an application form. The PDFs are the filed files,
   byte for byte. A Word copy is for a form that will not take a PDF: the
   resume's is written when the record is filed; the cover letter's is built
   from the filed letter the first time one is asked for, and kept beside the
   PDFs from then on. A record still waiting for review has nothing filed yet. */

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const decodeEntities = (text) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&amp;/g, '&');

const escapeText = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The filed cover letter as paragraphs, for its Word copy. BidBot files the
    letter as the text of a <textarea>; anything else is taken as markup. */
function coverParagraphs(source) {
  const box = /<textarea[^>]*>([\s\S]*?)<\/textarea>/i.exec(source);
  if (!box) return source;
  return decodeEntities(box[1])
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${escapeText(block).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

async function coverDocx(record) {
  if (record.cover_docx_path && fs.existsSync(record.cover_docx_path)) return record.cover_docx_path;
  const source = store.getCoverSource(record.id);
  if (!source || !record.dir_path) return null;
  const file = path.join(record.dir_path, 'cover.docx');
  await fs.promises.writeFile(file, resumeDocx(coverParagraphs(source)));
  store.setCoverDocx(record.id, file);
  console.log(`[docx] #${record.id} cover.docx built in ${record.dir_path}`);
  return file;
}

app.get('/api/records/:id/files/:name', async (req, res) => {
  const want = /^(resume|cover)\.(pdf|docx)$/.exec(req.params.name);
  if (!want) {
    return res.status(400).json({ ok: false, error: 'ask for resume.pdf, resume.docx, cover.pdf or cover.docx' });
  }
  const [, kind, ext] = want;
  const record = store.get(Number(req.params.id));
  if (!record) return res.status(404).json({ ok: false, error: 'No such record' });
  if (record.status !== 'saved') {
    return res.status(409).json({ ok: false, status: record.status, error: `nothing is filed yet: the record is ${record.status}` });
  }

  let file = null;
  try {
    if (ext === 'pdf') file = record[`${kind}_path`];
    else if (kind === 'resume') file = record.resume_docx_path;
    else file = await coverDocx(record);
  } catch (error) {
    return res.status(500).json({ ok: false, error: `could not build ${kind}.docx: ${error.message}` });
  }
  if (!file || !fs.existsSync(file) || path.extname(file).toLowerCase() !== `.${ext}`) {
    return res.status(404).json({ ok: false, error: `this record has no ${kind}.${ext}` });
  }

  res.setHeader('Content-Type', ext === 'pdf' ? 'application/pdf' : DOCX_TYPE);
  res.setHeader('Content-Length', fs.statSync(file).size);
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(path.basename(file))}"`);
  fs.createReadStream(file).pipe(res);
});

/**
 * Every address this machine answers on, loopback aside -- printed at startup
 * so the address to put in the dashboard's config is on screen rather than
 * looked up with ipconfig.
 */
const networkAddresses = () =>
  Object.values(os.networkInterfaces())
    .flat()
    .filter((face) => face && face.family === 'IPv4' && !face.internal)
    .map((face) => face.address);

const server = app.listen(config.port, config.host, () => {
  console.log(`[server] listening on http://localhost:${config.port}`);
  if (config.host === '0.0.0.0') {
    for (const address of networkAddresses()) {
      console.log(`[server] on the network http://${address}:${config.port}`);
    }
  }
  console.log(`[store]  ${config.dataRoot}`);
  console.log(`[db]     ${config.dbFile}`);
  console.log(`[users]  ${store.listUsers().length} tab(s)`);
});

const shutdown = () => {
  console.log('\n[server] shutting down');
  for (const client of clients) client.end();
  server.close(() => {
    store.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2000).unref();
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
