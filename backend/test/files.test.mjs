// A record's files for an application form (automate-bid-bot task 7.3),
// against a throwaway database: the PDFs are the filed bytes; the resume's
// Word copy is the one filed; the cover letter's is built on first request
// and kept; a record still in review has nothing to give.
//
//   node test/files.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { startServer, test, done } from './server.mjs';

const server = await startServer();

const bytes = async (url) => {
  const res = await fetch(`${server.base}${url}`);
  return { status: res.status, type: res.headers.get('content-type'), body: Buffer.from(await res.arrayBuffer()) };
};

// The text of a .docx: it is a zip, and the words are in word/document.xml.
function docxText(buffer) {
  const file = `${fs.mkdtempSync('/tmp/bidbot-docx-')}/f.docx`;
  fs.writeFileSync(file, buffer);
  const xml = execFileSync('unzip', ['-p', file, 'word/document.xml']).toString('utf8');
  fs.rmSync(file, { force: true });
  return xml.replace(/<w:tab\/>/g, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
}

// A resume as BidBot sends it: the whole page, built from a template.
const resume = `<!doctype html><html><head><style>body { font-family: Arial; } h1 { font-size: 20pt; }</style></head>
<body><h1 class="name">Ana Pop</h1><p class="title">Senior Data Engineer</p>
<p id="summary">Data engineer who builds streaming pipelines on Kafka and Spark.</p>
<div id="skills"><p>Streaming: Kafka, Flink, Spark Structured Streaming</p></div>
<div class="job"><h3>Acme — Senior Data Engineer</h3><ul data-exp="0"><li>Built the Kafka ingestion layer for 40 services.</li></ul></div>
<h2>Education</h2><p>Politehnica — BSc Computer Science, 2014</p></body></html>`;
const cover = '<textarea>Dear hiring team,\n\nI would like to apply for the Data Engineer role &amp; bring my Kafka work.\n\nKind regards,\nAna</textarea>';

let id;
let record;

try {
  await test('7.3 an Automatic tab files the PDFs', async () => {
    await server.post('/api/users', { name: 'Files' });
    const r = await server.post('/save-data', {
      company: 'Files Co', job_title: 'Data Engineer', job_url: 'https://example.com/f',
      user: 'Files', profile: 'ana', job_des: '<p>Build pipelines.</p>', resume, coverletter: cover,
    });
    assert.equal(r.status, 201, JSON.stringify(r.json) + server.log);
    id = r.json.id;
    record = (await server.get(`/api/records/${id}`)).json.record;
    assert.ok(record.resume_path.endsWith('.pdf') && record.cover_path.endsWith('.pdf'));
    assert.equal(record.cover_source, undefined, 'the letter is not sent with every record');
  });

  await test('7.3 resume.pdf and cover.pdf are the filed bytes', async () => {
    for (const kind of ['resume', 'cover']) {
      const r = await bytes(`/api/records/${id}/files/${kind}.pdf`);
      assert.equal(r.status, 200, kind);
      assert.equal(r.type, 'application/pdf');
      assert.ok(r.body.equals(fs.readFileSync(record[`${kind}_path`])), `${kind}.pdf is byte-identical`);
      assert.equal(r.body.subarray(0, 5).toString(), '%PDF-');
    }
  });

  await test('7.3 resume.docx parses and holds the resume’s text', async () => {
    const r = await bytes(`/api/records/${id}/files/resume.docx`);
    assert.equal(r.status, 200);
    assert.match(r.type, /wordprocessingml/);
    assert.ok(r.body.equals(fs.readFileSync(record.resume_docx_path)), 'the filed Word copy');
    const text = docxText(r.body);
    for (const s of ['Ana Pop', 'Built the Kafka ingestion layer for 40 services.', 'Politehnica']) assert.ok(text.includes(s), `${s} in ${text}`);
  });

  await test('7.3 cover.docx is built on first request, then kept', async () => {
    assert.equal(record.cover_docx_path, null);
    const first = await bytes(`/api/records/${id}/files/cover.docx`);
    assert.equal(first.status, 200, first.body.toString());
    const text = docxText(first.body);
    assert.ok(text.includes('Dear hiring team,'), text);
    assert.ok(text.includes('I would like to apply for the Data Engineer role &amp; bring my Kafka work.'), text);
    const after = (await server.get(`/api/records/${id}`)).json.record;
    assert.ok(after.cover_docx_path.endsWith('cover.docx'));
    assert.equal(after.dir_path, record.dir_path);
    assert.ok(fs.existsSync(after.cover_docx_path));
    const again = await bytes(`/api/records/${id}/files/cover.docx`);
    assert.ok(again.body.equals(first.body));
    assert.equal(server.log.match(/cover\.docx built/g)?.length, 1, 'built once');
    record = after;
  });

  await test('7.3 a record in review has nothing filed; a bad name or id is refused', async () => {
    await server.post('/api/users', { name: 'Checked' });
    await server.request('PATCH', `/api/users/${(await server.get('/api/users')).json.users.find((u) => u.name === 'Checked').id}`, { auto: false });
    const pending = await server.post('/save-data', { company: 'Wait Co', job_title: 'Engineer', user: 'Checked', resume, coverletter: cover });
    assert.equal(pending.status, 202);
    const r = await server.get(`/api/records/${pending.json.id}/files/resume.pdf`);
    assert.equal(r.status, 409);
    assert.equal(r.json.error, 'nothing is filed yet: the record is pending');
    assert.equal((await server.get(`/api/records/${id}/files/resume.txt`)).status, 400);
    assert.equal((await server.get(`/api/records/${id}/files/job_des.pdf`)).status, 400);
    assert.equal((await server.get('/api/records/99999/files/resume.pdf')).status, 404);
  });

  await test('7.3 deleting the record with its files removes the built cover.docx too', async () => {
    const r = await server.request('DELETE', `/api/records/${id}?files=1`);
    assert.equal(r.status, 200);
    assert.equal(fs.existsSync(record.cover_docx_path), false);
    assert.equal(fs.existsSync(record.resume_path), false);
  });
} finally {
  await server.stop();
}

done();
