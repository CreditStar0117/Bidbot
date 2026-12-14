// /save-data's hold (automate-bid-bot task 5.4), against a throwaway database:
// a held submission to an Automatic tab is filed pending with its reasons; one
// without `hold` behaves as it always has.
//
//   node test/hold.test.mjs
import assert from 'node:assert/strict';
import { startServer, test, done } from './server.mjs';

const server = await startServer();
const post = (body) => server.post('/save-data', body);

try {
  await test('5.4 the tab is Automatic', async () => {
    const { json } = await server.post('/api/users', { name: 'Romania' });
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
    const { json: listed } = await server.get(`/api/records/${r.json.id}`);
    const record = listed.record || listed;
    assert.equal(record.status, 'pending');
    assert.ok(record.hold_reasons.includes('Deloitte: 4 bullets, expected 5'));
  });

  await test('5.4 no hold → unchanged: filed at once on an Automatic tab, no reasons', async () => {
    const r = await post({ company: 'Plain Co', job_title: 'Engineer', job_url: 'https://example.com/2', user: 'Romania', profile: 'ana', unique: true });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.mode, 'auto');
    assert.equal(r.json.status, 'saved');
    const { json: listed } = await server.get(`/api/records/${r.json.id}`);
    assert.equal((listed.record || listed).hold_reasons, null);
  });

  await test('5.4 hold: false is no hold', async () => {
    const r = await post({ company: 'False Co', job_title: 'Engineer', user: 'Romania', hold: false, holdReasons: ['ignored'] });
    assert.equal(r.status, 201);
    assert.equal(r.json.mode, 'auto');
  });

  await test('5.4 a held record approves like any pending one', async () => {
    const held = await post({ company: 'Approve Co', job_title: 'Engineer', user: 'Romania', hold: true, holdReasons: ['x'] });
    const { status, json } = await server.post(`/api/records/${held.json.id}/approve`);
    assert.equal(status, 200, JSON.stringify(json));
    assert.equal((json.record || json).status, 'saved');
  });

  await test('5.4 the held submission is logged with its reasons', async () => {
    assert.match(server.log, /\[held\] #\d+ Held Co — Engineer \(Deloitte: 4 bullets, expected 5; eSolutions\.tech bullet 2: 18 words, at least 25\)/);
  });
} finally {
  await server.stop();
}
done();
