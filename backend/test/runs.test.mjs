// BidBot's run history in the collector (automate-bid-bot task 6.2), against
// a throwaway database: entries kept, listed newest first, a resend replacing
// the copy kept, and every open dashboard told.
//
//   node test/runs.test.mjs
import assert from 'node:assert/strict';
import { startServer, test, done } from './server.mjs';

const server = await startServer();

const entry = (id, startedAt, extra = {}) => ({
  id,
  kind: 'plan',
  planName: 'Morning EU',
  slot: startedAt,
  manual: false,
  startedAt,
  endedAt: startedAt + 60000,
  outcome: 'done',
  reason: null,
  tokens: { prompt: 100, completion: 50, total: 150 },
  capReached: [],
  pairs: [{ step: 1, source: 'hipo', title: 'data engineer', profile: 'EU data', cards: 9, accepted: 4, saved: 3, held: 1, reasons: [] }],
  ...extra,
});

try {
  await test('6.2 an entry is kept and listed back whole', async () => {
    const r = await server.post('/api/runs', { entry: entry('r_one', Date.UTC(2026, 11, 14, 8, 30)) });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.id, 'r_one');
    const { json } = await server.get('/api/runs');
    assert.equal(json.runs.length, 1);
    assert.deepEqual(json.runs[0], entry('r_one', Date.UTC(2026, 11, 14, 8, 30)));
  });

  await test('6.2 newest first, by when the run started — not when it arrived', async () => {
    // Sent late from the outbox: an older run arriving after a newer one.
    await server.post('/api/runs', { entry: entry('r_three', Date.UTC(2026, 11, 15, 8, 30)) });
    await server.post('/api/runs', { entry: entry('r_two', Date.UTC(2026, 11, 14, 13, 30)) });
    const { json } = await server.get('/api/runs');
    assert.deepEqual(json.runs.map((r) => r.id), ['r_three', 'r_two', 'r_one']);
  });

  await test('6.2 sent twice, an entry replaces its copy', async () => {
    await server.post('/api/runs', { entry: entry('r_two', Date.UTC(2026, 11, 14, 13, 30), { outcome: 'stopped' }) });
    const { json } = await server.get('/api/runs');
    assert.equal(json.runs.length, 3);
    assert.equal(json.runs.find((r) => r.id === 'r_two').outcome, 'stopped');
  });

  await test('6.2 an entry with no id is refused', async () => {
    const r = await server.post('/api/runs', { entry: { kind: 'plan' } });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /id is required/);
  });

  await test('6.2 the dashboard snapshot carries the runs, newest first', async () => {
    const { json } = await server.get('/api/state');
    assert.deepEqual(json.runs.map((r) => r.id), ['r_three', 'r_two', 'r_one']);
  });

  await test('6.2 an open dashboard is told about a new run as it arrives', async () => {
    const controller = new AbortController();
    const res = await fetch(`${server.base}/api/stream`, { signal: controller.signal });
    const reader = res.body.getReader();
    let text = '';
    const seen = (async () => {
      while (!text.includes('event: run')) {
        const { value, done: end } = await reader.read();
        if (end) break;
        text += new TextDecoder().decode(value);
      }
    })();
    await new Promise((r) => setTimeout(r, 100));
    await server.post('/api/runs', { entry: entry('r_four', Date.UTC(2026, 11, 16, 8, 30)) });
    await Promise.race([seen, new Promise((_, no) => setTimeout(() => no(new Error('no run event')), 3000))]);
    controller.abort();
    const line = text.split('\n').find((l, i, all) => all[i - 1] === 'event: run' && l.startsWith('data: '));
    assert.equal(JSON.parse(line.slice(6)).run.id, 'r_four');
  });
} finally {
  await server.stop();
}
done();
