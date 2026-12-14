// The real server on a spare port, with its own DB_FILE and DATA_ROOT in a
// temporary folder, and a tiny test runner. Stops only the server it started.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bidbot-backend-'));
  const port = 4590 + Math.floor(Math.random() * 300);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(backend, 'src/server.js')], {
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
  const server = { base, port, log: '' };
  child.stdout.on('data', (d) => (server.log += d));
  child.stderr.on('data', (d) => (server.log += d));

  server.request = async (method, url, body) => {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try {
      json = await res.json();
    } catch {}
    return { status: res.status, json };
  };
  server.post = (url, body) => server.request('POST', url, body ?? {});
  server.get = (url) => server.request('GET', url);
  server.stop = async () => {
    if (child.exitCode === null) {
      child.kill();
      await new Promise((r) => child.once('exit', r));
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };

  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return server;
    } catch {}
    await sleep(100);
  }
  await server.stop();
  throw new Error(`the server did not start:\n${server.log}`);
}

let passed = 0;
let failed = 0;

export async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n     ${String(err?.stack || err).split('\n').slice(0, 4).join('\n     ')}`);
  }
}

export function done() {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
