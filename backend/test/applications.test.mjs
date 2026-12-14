// Receipts (automate-bid-bot task 11.4), against a throwaway database: a
// confirmed application stores every field with its source, the files and the
// screenshot, and the record shows applied by BidBot; the other outcomes are
// stored too, and set the record as the design says.
//
//   node test/applications.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, test, done } from './server.mjs';

const server = await startServer();

// A one-pixel PNG, as captureVisibleTab hands one back.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const resume = '<!doctype html><html><body><h1>Ana Pop</h1><p>Data engineer.</p></body></html>';
const cover = '<textarea>Dear team,\n\nI would like to apply.</textarea>';

async function saved(company) {
  const r = await server.post('/save-data', {
    company, job_title: 'Data Engineer', job_url: `https://example.com/${company}`,
    user: 'Receipts', profile: 'ana', job_des: '<p>Pipelines.</p>', resume, coverletter: cover,
  });
  assert.equal(r.status, 201, JSON.stringify(r.json) + server.log);
  return r.json.id;
}

const receipt = (recordId, extra = {}) => ({
  record_id: recordId,
  outcome: 'confirmed',
  reason: 'Thank you for applying',
  site: 'jobs.lever.co',
  adapter: null,
  url: 'https://jobs.lever.co/acme/1/apply',
  mode: 'automatic',
  submitted_by: 'bidbot',
  started_at: '2026-12-14T08:00:00.000Z',
  submitted_at: '2026-12-14T08:02:00.000Z',
  confirmed_at: '2026-12-14T08:02:05.000Z',
  confirmation: 'Thank you for applying',
  fields: [
    { question: 'Resume/CV', answer: 'Ana_Pop_Resume.pdf', source: 'record', required: true, kept: true },
    { question: 'First name', answer: 'Ana', source: 'details', required: true, kept: true },
    { question: 'How did you hear about us?', answer: 'Job board', source: 'stored', required: false, kept: true },
    { question: 'Years with Kafka', answer: '6', source: 'derived', required: true, kept: true },
    { question: 'English level', answer: 'Advanced', source: 'option', required: false, kept: true },
    { question: 'Why do you want to join us?', answer: 'Because…', source: 'generated', required: true, kept: true },
    { question: 'Security clearance?', answer: 'No', source: 'person', required: true, kept: true },
  ],
  files: [{ name: 'Ana_Pop_Resume.pdf', type: 'application/pdf', which: 'resume' }],
  screenshot: `data:image/png;base64,${PNG}`,
  ...extra,
});

try {
  await server.post('/api/users', { name: 'Receipts' });
  let id;
  let application;

  await test('11.4 a confirmed application stores every field with its source, the files and the screenshot', async () => {
    id = await saved('Confirmed Co');
    const r = await server.post('/api/applications', receipt(id));
    assert.equal(r.status, 201, JSON.stringify(r.json));
    application = r.json.application;
    const list = (await server.get(`/api/records/${id}/applications`)).json.applications;
    assert.equal(list.length, 1);
    const a = list[0];
    assert.equal(a.outcome, 'confirmed');
    assert.equal(a.site, 'jobs.lever.co');
    assert.equal(a.mode, 'automatic');
    assert.equal(a.submitted_by, 'bidbot');
    assert.equal(a.submitted_at, '2026-12-14T08:02:00.000Z');
    assert.deepEqual(a.fields.map((f) => [f.question, f.answer, f.source]), receipt(id).fields.map((f) => [f.question, f.answer, f.source]));
    assert.deepEqual(a.files, receipt(id).files);
    assert.ok(a.screenshot_path && fs.existsSync(a.screenshot_path), 'the screenshot is on disk');
    const record = (await server.get(`/api/records/${id}`)).json.record;
    assert.equal(path.dirname(a.screenshot_path), record.dir_path, "kept in the record's folder");
    const png = await fetch(`${server.base}/api/applications/${a.id}/screenshot`);
    assert.equal(png.headers.get('content-type'), 'image/png');
    assert.ok(Buffer.from(await png.arrayBuffer()).equals(Buffer.from(PNG, 'base64')));
  });

  await test('11.4 the record shows applied by BidBot, with its receipt', async () => {
    const record = (await server.get(`/api/records/${id}`)).json.record;
    assert.equal(record.apply_status, 'applied');
    assert.equal(record.applied_by, 'bidbot');
    assert.equal(record.receipt_id, application.id);
    assert.ok(record.apply_status_at);
  });

  await test('11.4 the receipt reads as a page', async () => {
    const res = await fetch(`${server.base}/api/applications/${application.id}/view`);
    const html = await res.text();
    assert.equal(res.status, 200);
    for (const s of ['Confirmed Co', 'Submitted by', 'BidBot', 'Years with Kafka', 'the master resume', 'generated', 'you, in Needs you', `/api/applications/${application.id}/screenshot`]) {
      assert.ok(html.includes(s), s);
    }
  });

  await test('11.4 Needs-you and unconfirmed outcomes are stored and leave the record as it was', async () => {
    const other = await saved('Waiting Co');
    for (const outcome of ['needs-you', 'not-confirmed']) {
      const r = await server.post('/api/applications', receipt(other, { outcome, reason: 'signin: sign-in required', screenshot: null, submitted_by: null }));
      assert.equal(r.status, 201);
    }
    const list = (await server.get(`/api/records/${other}/applications`)).json.applications;
    assert.deepEqual(list.map((a) => a.outcome), ['not-confirmed', 'needs-you']);
    const record = (await server.get(`/api/records/${other}`)).json.record;
    assert.equal(record.apply_status, 'none');
    assert.equal(record.applied_by, null);
  });

  await test("11.3 the site's already-applied message: applied, by the person", async () => {
    const other = await saved('Already Co');
    await server.post('/api/applications', receipt(other, { outcome: 'already-applied', reason: 'You have already applied', submitted_by: null, screenshot: null }));
    const record = (await server.get(`/api/records/${other}`)).json.record;
    assert.equal(record.apply_status, 'applied');
    assert.equal(record.applied_by, 'person');
  });

  await test('8.5 a closed posting: cancelled, with the reason "closed"', async () => {
    const other = await saved('Closed Co');
    await server.post('/api/applications', receipt(other, { outcome: 'closed', reason: 'no longer accepting applications', submitted_by: null, screenshot: null }));
    const record = (await server.get(`/api/records/${other}`)).json.record;
    assert.equal(record.apply_status, 'cancelled');
    assert.equal(record.apply_reason, 'closed');
  });

  await test('11.4 after Approve or by hand: applied by the person', async () => {
    const other = await saved('Approved Co');
    await server.post('/api/applications', receipt(other, { submitted_by: 'person', mode: 'supervised' }));
    assert.equal((await server.get(`/api/records/${other}`)).json.record.applied_by, 'person');
    const byHand = await saved('By Hand Co');
    await server.post(`/api/records/${byHand}/apply-status`, { status: 'applied' });
    assert.equal((await server.get(`/api/records/${byHand}`)).json.record.applied_by, 'person', 'the dashboard button is the person');
    await server.post(`/api/records/${byHand}/apply-status`, { status: 'none' });
    assert.equal((await server.get(`/api/records/${byHand}`)).json.record.applied_by, null);
  });

  await test('11.4 a receipt for no record, or with no known outcome, is refused', async () => {
    assert.equal((await server.post('/api/applications', receipt(99999))).status, 404);
    assert.equal((await server.post('/api/applications', receipt(id, { outcome: 'maybe' }))).status, 400);
  });

  await test('11.4 deleting a record with its files takes the screenshot too', async () => {
    const shot = (await server.get(`/api/applications/${application.id}`)).json.application.screenshot_path;
    assert.ok(fs.existsSync(shot));
    const r = await server.request('DELETE', `/api/records/${id}?files=1`);
    assert.equal(r.status, 200);
    assert.equal(fs.existsSync(shot), false);
    assert.equal((await server.get(`/api/applications/${application.id}`)).status, 404, 'the receipt went with it');
  });
} finally {
  await server.stop();
}

done();
