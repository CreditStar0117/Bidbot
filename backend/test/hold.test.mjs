// /save-data's hold (automate-bid-bot task 5.4), against a throwaway database:
// a held submission to an Automatic tab is filed pending with its reasons; one
// without `hold` behaves as it always has.
//
// Starts the real server on a spare port with its own DB_FILE and DATA_ROOT
// in a temporary folder, and stops it (only it) at the end.
//
//   node test/hold.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bidbot-hold-'));
const port = 4590 + Math.floor(Math.random() * 300);
const base = `http://127.0.0.1:${port}`;

const server = spawn(process.execPath, [path.join(backend, 'src/server.js')], {
  env: {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DB_FILE: path.join(dir, 'test.db'),
    DATA_ROOT: path.join(dir, 'data'),
    AUTO_SAVE: 'true',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function up() {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error(`the server did not start:\n${log}`);
}

const post = async (body) => {
  const res = await fetch(`${base}/save-data`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
};

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n     ${String(err?.stack || err).split('\n').slice(0, 4).join('\n     ')}`);
  }
}

try {
  await up();

  await test('5.4 the tab is Automatic', async () => {
    const res = await fetch(`${base}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Romania' }),
    });
    const json = await res.json();
    const user = json.user || json;
    assert.equal(Boolean(user.auto), true, JSON.stringify(json));
  });

  await test('5.4 held + Automatic → pending, with its reasons', async () => {
    const r = await post({
      company: 'Held Co',
      job_title: 'Engineer',
      job_url: 'https://example.com/1',
      user: 'Romania',
      profile: 'ana',
      unique: true,
      hold: true,
      holdReasons: ['Deloitte: 4 bullets, expected 5', ' ', 'eSolutions.tech bullet 2: 18 words, at least 25'],
    });
    assert.equal(r.status, 202);
    assert.equal(r.json.status, 'pending');
    assert.equal(r.json.mode, 'check');
    assert.deepEqual(JSON.parse(r.json.record.hold_reasons), [
      'Deloitte: 4 bullets, expected 5',
      'eSolutions.tech bullet 2: 18 words, at least 25',
    ]);
    const listed = await (await fetch(`${base}/api/records/${r.json.id}`)).json();
    const record = listed.record || listed;
    assert.equal(record.status, 'pending');
    assert.ok(record.hold_reasons.includes('Deloitte: 4 bullets, expected 5'));
  });

  await test('5.4 no hold → unchanged: filed at once on an Automatic tab, no reasons', async () => {
    const r = await post({ company: 'Plain Co', job_title: 'Engineer', job_url: 'https://example.com/2', user: 'Romania', profile: 'ana', unique: true });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.mode, 'auto');
    assert.equal(r.json.status, 'saved');
    const listed = await (await fetch(`${base}/api/records/${r.json.id}`)).json();
    assert.equal((listed.record || listed).hold_reasons, null);
  });

  await test('5.4 hold: false is no hold', async () => {
    const r = await post({ company: 'False Co', job_title: 'Engineer', user: 'Romania', hold: false, holdReasons: ['ignored'] });
    assert.equal(r.status, 201);
    assert.equal(r.json.mode, 'auto');
  });

  await test('5.4 a held record approves like any pending one', async () => {
    const held = await post({ company: 'Approve Co', job_title: 'Engineer', user: 'Romania', hold: true, holdReasons: ['x'] });
    const res = await fetch(`${base}/api/records/${held.json.id}/approve`, { method: 'POST' });
    const json = await res.json();
    assert.equal(res.ok, true, JSON.stringify(json));
    assert.equal((json.record || json).status, 'saved');
  });

  await test('5.4 the held submission is logged with its reasons', async () => {
    assert.match(log, /\[held\] #\d+ Held Co — Engineer \(Deloitte: 4 bullets, expected 5; eSolutions\.tech bullet 2: 18 words, at least 25\)/);
  });
} finally {
  server.kill();
  await new Promise((r) => server.once('exit', r));
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
