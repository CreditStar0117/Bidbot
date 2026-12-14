// The dashboard's Runs view (automate-bid-bot task 6.3), in headless Chrome:
// entries listed newest first, a row opening to its step breakdown, and a run
// that arrives while the page is open appearing in its place.
//
// Starts a throwaway backend (../backend/test/server.mjs), the Vite dev server
// pointed at it, and an isolated headless Chrome — and stops only those.
//
//   node test/runs.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, test, done } from '../../backend/test/server.mjs';

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = ['google-chrome', 'chromium', 'chromium-browser'].find((bin) =>
  (process.env.PATH || '').split(':').some((dir) => fs.existsSync(path.join(dir, bin))),
);
const VITE_PORT = 5790;
const CDP_PORT = 9335;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(url, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    if (Date.now() > end) throw new Error(`${url} did not come up`);
    await sleep(150);
  }
}

const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const counts = (c) => ({ cards: 0, accepted: 0, duplicates: 0, notRemote: 0, generated: 0, regenerated: 0, saved: 0, held: 0, failed: 0, retries: 0, capped: 0, reasons: [], ...c });
const run = (id, startedAt, extra = {}) => ({
  id,
  kind: 'plan',
  planName: 'Morning EU',
  slot: startedAt,
  manual: false,
  startedAt,
  endedAt: startedAt + 40 * 60000,
  outcome: 'done',
  reason: null,
  tokens: { prompt: 30000, completion: 12000, total: 42000 },
  capReached: [],
  pairs: [
    { step: 1, source: 'ejobs', board: 'eJobs', title: 'software engineer', profile: 'EU full stack', ...counts({ cards: 18, accepted: 9, generated: 9, saved: 8, held: 1, reasons: [{ kind: 'held', title: 'Backend Engineer', company: 'Acme', reason: 'Deloitte: 4 bullets, expected 5' }] }) },
    { step: 2, source: 'hipo', board: 'Hipo', title: 'data engineer', profile: 'route by title', blocked: 'bot check — a Cloudflare challenge', ...counts({}) },
  ],
  ...extra,
});

const server = await startServer();
const children = [];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bidbot-dash-'));

try {
  // Two runs before the page opens; the older sent last, as an outbox would.
  await server.post('/api/runs', { entry: run('r_tue', at(15, 8, 30)) });
  await server.post('/api/runs', { entry: run('r_mon', at(14, 8, 30), { planName: 'Lunch', outcome: 'missed', reason: 'Chrome was closed', pairs: [] }) });

  const vite = spawn(process.execPath, [path.join(frontend, 'node_modules/vite/bin/vite.js'), '--port', String(VITE_PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: frontend,
    env: { ...process.env, VITE_API_URL: server.base },
    stdio: 'ignore',
  });
  children.push(vite);
  await waitFor(`http://127.0.0.1:${VITE_PORT}/`);

  if (!CHROME) throw new Error('no Chrome or Chromium on PATH');
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1400,1800', 'about:blank'], { stdio: 'ignore' });
  children.push(chrome);
  await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`);
  const target = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?http://127.0.0.1:${VITE_PORT}/`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const waiting = new Map();
  const problems = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) {
      waiting.get(m.id)(m);
      waiting.delete(m.id);
    }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const cdp = (method, params = {}) =>
    new Promise((resolve) => {
      const n = ++id;
      waiting.set(n, resolve);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  await cdp('Runtime.enable');
  const evaluate = async (fn) => {
    const r = await cdp('Runtime.evaluate', { expression: `(${fn})()`, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'evaluate failed');
    return r.result.result.value;
  };
  const until = async (fn, what, ms = 10000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await evaluate(fn);
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await sleep(100);
    }
  };

  await test('6.3 runs are listed newest first', async () => {
    await until(() => document.querySelectorAll('.runs-list > li').length === 2, 'the runs');
    const rows = await evaluate(() => [...document.querySelectorAll('.runs-row')].map((b) => b.innerText.replace(/\s+/g, ' ').trim()));
    assert.match(rows[0], /Morning EU done 8 saved · 1 held · Hipo blocked$/);
    assert.match(rows[1], /Lunch missed Chrome was closed$/);
  });

  await test('6.3 a run opens to its step breakdown', async () => {
    await evaluate(() => document.querySelector('.runs-row').click());
    await until(() => !!document.querySelector('.runs-steps table'), 'the steps');
    const cells = await evaluate(() =>
      [...document.querySelectorAll('.runs-steps tbody tr')].map((tr) => [...tr.children].map((td) => td.innerText.trim())),
    );
    assert.deepEqual(cells[0].slice(0, 10), ['1', 'eJobs · “software engineer”', 'EU full stack', '18', '9', '0', '9', '8', '1', '0']);
    assert.match(cells[0][10], /held · Backend Engineer \(Acme\): Deloitte: 4 bullets, expected 5/);
    assert.equal(cells[1][1], 'Hipo · “data engineer”');
    assert.match(cells[1][10], /Blocked: bot check — a Cloudflare challenge/);
    const sub = await evaluate(() => document.querySelector('.runs-body .panel-sub').innerText);
    assert.match(sub, /42,000 OpenAI tokens/);
  });

  await test('6.3 a run arriving while the page is open takes its place', async () => {
    await server.post('/api/runs', { entry: run('r_wed', at(16, 8, 30), { planName: 'Wednesday' }) });
    await until(() => document.querySelectorAll('.runs-list > li').length === 3, 'the new run');
    const names = await evaluate(() => [...document.querySelectorAll('.runs-name')].map((n) => n.innerText));
    assert.deepEqual(names, ['Wednesday', 'Morning EU', 'Lunch']);
  });

  const shot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync(path.join(process.env.BIDBOT_SHOTS || os.tmpdir(), 'bidbot-dashboard-runs.png'), Buffer.from(shot.result.data, 'base64'));

  await test('6.3 no errors in the page', async () => {
    assert.deepEqual(problems, []);
  });
  ws.close();
} finally {
  for (const child of children.reverse()) {
    if (child.exitCode === null) {
      child.kill();
      await new Promise((r) => child.once('exit', r));
    }
  }
  fs.rmSync(profile, { recursive: true, force: true });
  await server.stop();
}
done();
