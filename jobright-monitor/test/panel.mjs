// Drives the real side panel in a headless Chrome.
//
// The verify harness (.claude/skills/verify/harness-server.js) serves the
// panel's own files with the real background.js bridged in; this starts that
// server and an isolated headless Chrome (its own profile, its own debugging
// port), runs a scenario inside the page over the DevTools protocol, and
// stops both — only the processes it started.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EXT } from "./harness.mjs";

const HARNESS = path.join(EXT, ".claude/skills/verify/harness-server.js");
const PANEL_URL = "http://localhost:5759/sidepanel.html";
const CDP_PORT = 9333;
const CHROME = ["google-chrome", "chromium", "chromium-browser"].find((bin) =>
  (process.env.PATH || "").split(":").some((dir) => fs.existsSync(path.join(dir, bin)))
);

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

// `before`: page source run before anything in the panel loads, e.g. to seed
// window.__seedStorage or answer the collector's URLs without reaching it.
export async function openPanel({ width = 420, height = 1600, before = null } = {}) {
  if (!CHROME) throw new Error("no Chrome or Chromium on PATH");
  const children = [];
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "bidbot-panel-"));

  const server = spawn(process.execPath, [HARNESS], { stdio: "ignore" });
  children.push(server);
  await waitFor(PANEL_URL);

  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "about:blank"
    ],
    { stdio: "ignore" }
  );
  children.push(chrome);
  await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`);

  const target = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));

  let id = 0;
  const waiting = new Map();
  const problems = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) {
      waiting.get(m.id)(m);
      waiting.delete(m.id);
    }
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
  if (before) await cdp("Page.addScriptToEvaluateOnNewDocument", { source: before });
  await cdp("Page.navigate", { url: PANEL_URL });
  await sleep(1200);

  return {
    problems,
    // Runs an async function in the page and returns what it returns. The
    // function is sent as source: it sees the page's globals, not this file's.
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
    async shot(file) {
      const r = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      fs.writeFileSync(file, Buffer.from(r.result.data, "base64"));
    },
    async close() {
      try {
        ws.close();
      } catch {}
      for (const child of children.reverse()) child.kill("SIGTERM");
      await sleep(300);
      fs.rmSync(profile, { recursive: true, force: true });
    }
  };
}

// Helpers injected into the page, for scenarios to call as `h.…`.
export const PAGE_HELPERS = `
  window.h = {
    $: (id) => document.getElementById(id),
    until: async (fn, ms = 5000) => {
      for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 40))) {
        const v = fn();
        if (v) return v;
      }
      return false;
    },
    pick: (el, value) => { el.value = value; el.dispatchEvent(new Event("change", { bubbles: true })); },
    type: (el, value) => { el.value = value; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); },
    click: (el) => el.click(),
    visible: (el) => !!el && el.offsetParent !== null,
    send: (msg) => new Promise((r) => chrome.runtime.sendMessage(msg).then(r, (e) => r({ ok: false, error: String(e) }))),
    text: (el) => (el?.textContent || "").replace(/\\s+/g, " ").trim()
  };
  true;
`;
