// A headless Chrome for tests: real layout, real events, real frameworks.
//
// startBrowser() launches an isolated Chrome (its own profile and debugging
// port) and a static server over the extension folder, so fixture pages under
// test/fixtures/ and the extension's own scripts load from one origin.
// page.inject() runs content scripts in a page under a stand-in `chrome`
// that records what they send and lets a test deliver messages to them, the
// way the worker would. close() stops only what this started.

import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { EXT } from "./harness.mjs";

const CHROME = ["google-chrome", "chromium", "chromium-browser"].find((bin) =>
  (process.env.PATH || "").split(":").some((dir) => fs.existsSync(path.join(dir, bin)))
);
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(url, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {}
    if (Date.now() > end) throw new Error(`${url} did not come up`);
    await sleep(150);
  }
}

// Serves the extension folder. `routes` can answer a path itself, for
// fixtures that need a server (an upload, a form that posts).
function staticServer(routes = {}) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const route = routes[`${req.method} ${url.pathname}`] || routes[url.pathname];
    if (route) return route(req, res, url);
    const file = path.join(EXT, decodeURIComponent(url.pathname));
    if (!file.startsWith(EXT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

// The stand-in `chrome` a content script sees: what it sends is recorded in
// window.__sent; window.__deliver(message) hands a message to its listeners
// and resolves with the reply, as chrome.tabs.sendMessage would.
const CHROME_STUB = `
  (() => {
    if (window.__deliver) return;
    window.__sent = [];
    window.__listeners = [];
    window.chrome = {
      runtime: {
        id: "test",
        sendMessage(message) { window.__sent.push(JSON.parse(JSON.stringify(message))); return Promise.resolve(window.__answer?.(message)); },
        onMessage: { addListener: (fn) => window.__listeners.push(fn), removeListener() {} },
        getURL: (p) => location.origin + "/" + p
      }
    };
    window.__deliver = (message) => new Promise((resolve) => {
      let async = false;
      for (const fn of window.__listeners) {
        let answered = false;
        const keep = fn(message, { id: "worker" }, (reply) => { answered = true; resolve(reply); });
        if (keep === true) { async = true; break; }
        if (answered) return;
      }
      if (!async) resolve(undefined);
    });
    // Every click the page receives, trusted or not, is counted.
    window.__clicks = [];
    document.addEventListener("click", (e) => window.__clicks.push(e.target?.outerHTML?.slice(0, 80) || String(e.target)), true);
  })();
`;

export async function startBrowser({ routes = {}, port = 9334 } = {}) {
  if (!CHROME) throw new Error("no Chrome or Chromium on PATH");
  const server = await staticServer(routes);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "bidbot-browser-"));
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "about:blank"
    ],
    { stdio: "ignore" }
  );
  await waitFor(`http://127.0.0.1:${port}/json/version`);

  const pages = [];

  async function newPage(url, { width = 1200, height = 1600 } = {}) {
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener("open", r, { once: true }));
    let id = 0;
    const waiting = new Map();
    const problems = [];
    const loaded = [];
    const listeners = new Map(); // CDP event -> [fn]
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      if (m.method) for (const fn of listeners.get(m.method) || []) fn(m.params);
      if (m.id && waiting.has(m.id)) {
        waiting.get(m.id)(m);
        waiting.delete(m.id);
      }
      if (m.method === "Page.loadEventFired") loaded.splice(0).forEach((r) => r());
      if (m.method === "Runtime.exceptionThrown") {
        const d = m.params.exceptionDetails;
        problems.push(`exception: ${d.exception?.description || d.text}`);
      }
      if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
        problems.push(`console.error: ${m.params.args.map((a) => a.value ?? a.description).join(" ")}`);
      }
    });
    const cdp = (method, params = {}) =>
      new Promise((resolve) => {
        const i = ++id;
        waiting.set(i, resolve);
        ws.send(JSON.stringify({ id: i, method, params }));
      });

    await cdp("Runtime.enable");
    await cdp("Page.enable");
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

    const page = {
      problems,
      cdp,
      // A CDP event's handler, e.g. Fetch.requestPaused once Fetch is enabled.
      on(method, fn) {
        if (!listeners.has(method)) listeners.set(method, []);
        listeners.get(method).push(fn);
      },
      async goto(to) {
        page.world = null;
        const done = new Promise((r) => loaded.push(r));
        await cdp("Page.navigate", { url: to.startsWith("http") ? to : origin + to });
        await Promise.race([done, sleep(10000)]);
      },
      // Runs an async function in the page and returns what it returns. The
      // function goes as source: it sees the page's globals, not this file's.
      async run(fn, ...args) {
        const r = await cdp("Runtime.evaluate", {
          expression: `(${fn})(...${JSON.stringify(args)})`,
          awaitPromise: true,
          returnByValue: true
        });
        if (r.result?.exceptionDetails) {
          throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
        }
        return r.result?.result?.value;
      },
      async eval(source) {
        const r = await cdp("Runtime.evaluate", { expression: source, awaitPromise: true, returnByValue: true });
        if (r.result?.exceptionDetails) {
          throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
        }
        return r.result?.result?.value;
      },
      // Content scripts, in order, under the stand-in chrome.
      async inject(...files) {
        await page.eval(CHROME_STUB);
        for (const file of files) await page.eval(fs.readFileSync(path.join(EXT, file), "utf8") + "\n;true");
      },
      // Content scripts in a world of their own, as Chrome runs them: the
      // page's DOM, not its JavaScript. `frame` picks a frame by a test on its
      // URL; the top frame by default. deliver/sent/clicks then talk to it.
      async injectIsolated(files, { frame = null } = {}) {
        const tree = (await cdp("Page.getFrameTree")).result.frameTree;
        const all = [];
        const walk = (node) => {
          all.push(node.frame);
          for (const child of node.childFrames || []) walk(child);
        };
        walk(tree);
        const target = frame ? all.find((f) => frame(f.url)) : all[0];
        if (!target) throw new Error("no such frame");
        const world = await cdp("Page.createIsolatedWorld", { frameId: target.id, worldName: `bidbot-${Date.now()}` });
        page.world = world.result.executionContextId;
        await page.evalIn(page.world, CHROME_STUB);
        for (const file of files) await page.evalIn(page.world, fs.readFileSync(path.join(EXT, file), "utf8") + "\n;true");
        return target;
      },
      async evalIn(contextId, source) {
        const r = await cdp("Runtime.evaluate", { expression: source, contextId, awaitPromise: true, returnByValue: true });
        if (r.result?.exceptionDetails) {
          throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
        }
        return r.result?.result?.value;
      },
      world: null,
      deliver: (message) =>
        page.world
          ? page.evalIn(page.world, `window.__deliver(${JSON.stringify(message)})`)
          : page.run((m) => window.__deliver(m), message),
      sent: () => (page.world ? page.evalIn(page.world, "window.__sent") : page.run(() => window.__sent)),
      clicks: () => (page.world ? page.evalIn(page.world, "window.__clicks") : page.run(() => window.__clicks)),
      async shot(file) {
        const r = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
        fs.writeFileSync(file, Buffer.from(r.result.data, "base64"));
      },
      async close() {
        try {
          ws.close();
        } catch {}
        await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => {});
      }
    };
    pages.push(page);
    if (url) await page.goto(url);
    return page;
  }

  return {
    origin,
    newPage,
    async close() {
      for (const p of pages) await p.close();
      chrome.kill("SIGTERM");
      server.close();
      await sleep(300);
      fs.rmSync(profile, { recursive: true, force: true });
    }
  };
}
