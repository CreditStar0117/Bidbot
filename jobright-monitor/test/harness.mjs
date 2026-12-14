// A stand-in for Chrome around the real service worker.
//
// background.js runs here unmodified: it is imported from its own folder, so
// its imports resolve as they do in the browser, and it talks to a `chrome`
// built below. Storage behaves like Chrome's (structured copies, local and
// session kept apart); listeners and alarms are captured so a test can fire
// them; tabs, boards and detail pages are simulated; the backend and OpenAI
// are fake endpoints a test can program.
//
// A "worker restart" is a fresh import of background.js over the same
// storage — memory is lost, storage.local and storage.session are not, the
// way Chrome tears a worker down and starts another.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------------------
// A tiny runner: named tests, one line each, a failing one fails the process.
// ---------------------------------------------------------------------------

let passed = 0;
let failed = 0;

export async function test(name, fn) {
  try {
    await fn();
    passed++;
    process.stdout.write(`ok   ${name}\n`);
  } catch (err) {
    failed++;
    process.stdout.write(`FAIL ${name}\n     ${String(err?.stack || err).split("\n").slice(0, 4).join("\n     ")}\n`);
  }
}

export function done() {
  process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
  // A worker left mid-run keeps timers alive; the test is over regardless.
  process.exit(failed ? 1 : 0);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Waits for a condition, failing with `what` after `ms`.
export async function until(cond, what = "condition", ms = 5000) {
  const start = Date.now();
  for (;;) {
    const v = await cond();
    if (v) return v;
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

// ---------------------------------------------------------------------------
// Chrome
// ---------------------------------------------------------------------------

// Chrome match patterns ("https://www.ejobs.ro/*") as a test on a URL.
function matchesPattern(pattern, url) {
  const re = new RegExp(
    "^" +
      pattern
        .split("*")
        .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*") +
      "$"
  );
  return re.test(url);
}

export function createChrome() {
  const local = {};
  const session = {};
  const state = {
    local,
    session,
    listeners: { message: [], alarm: [], tabRemoved: [], tabUpdated: [], tabCreated: [], notificationClicked: [] },
    alarms: new Map(),
    tabs: new Map(),
    windows: new Map(),
    nextTabId: 100,
    nextWindowId: 10,
    notifications: [],
    sidePanelOpens: [],
    broadcasts: [],
    executeScript: [],
    // tabId -> function(message, tab) answering what a content script would
    pages: new Map(),
    // url -> function(message, tab) for tabs created later
    pageFor: (_url) => null,
    // url -> false for a tab that never finishes loading
    loads: (_url) => true
  };

  const area = (bag) => ({
    async get(keys) {
      const list =
        keys == null ? Object.keys(bag) : typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      const out = {};
      for (const k of list) {
        if (k in bag) out[k] = structuredClone(bag[k]);
        else if (keys && typeof keys === "object" && !Array.isArray(keys) && keys[k] !== undefined) out[k] = keys[k];
      }
      return out;
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) bag[k] = structuredClone(v);
    },
    async remove(keys) {
      for (const k of [].concat(keys)) delete bag[k];
    },
    async clear() {
      for (const k of Object.keys(bag)) delete bag[k];
    }
  });

  const event = (list) => ({
    addListener: (fn) => list.push(fn),
    removeListener: (fn) => {
      const i = list.indexOf(fn);
      if (i !== -1) list.splice(i, 1);
    },
    hasListener: (fn) => list.includes(fn)
  });

  function answerFor(tabId) {
    const tab = state.tabs.get(tabId);
    if (!tab) return null;
    return state.pages.get(tabId) || state.pageFor(tab.url, tab) || null;
  }

  const chrome = {
    runtime: {
      onMessage: event(state.listeners.message),
      onInstalled: event([]),
      onStartup: event([]),
      getURL: (p) => pathToFileURL(path.join(EXT, p)).href,
      // The worker's broadcasts to the panel.
      async sendMessage(message) {
        state.broadcasts.push(structuredClone(message));
      },
      async getPlatformInfo() {
        return { os: "linux" };
      },
      lastError: undefined
    },
    storage: { local: area(local), session: area(session) },
    alarms: {
      async create(name, info) {
        state.alarms.set(name, { name, ...info });
      },
      async clear(name) {
        return state.alarms.delete(name);
      },
      async get(name) {
        return state.alarms.get(name);
      },
      async getAll() {
        return [...state.alarms.values()];
      },
      onAlarm: event(state.listeners.alarm)
    },
    tabs: {
      async create(opts) {
        const id = state.nextTabId++;
        const windowId = opts.windowId ?? 1;
        const status = state.loads(opts.url) === false ? "loading" : "complete";
        const tab = { id, url: opts.url, status, active: !!opts.active, windowId, openerTabId: opts.openerTabId };
        state.tabs.set(id, tab);
        for (const fn of [...state.listeners.tabCreated]) fn({ ...tab });
        return { ...tab };
      },
      async update(id, opts) {
        const tab = state.tabs.get(id);
        if (!tab) throw new Error(`No tab with id: ${id}`);
        Object.assign(tab, opts);
        if (opts.url) state.pages.delete(id); // a navigation loses the page's script
        return { ...tab };
      },
      async get(id) {
        const tab = state.tabs.get(id);
        if (!tab) throw new Error(`No tab with id: ${id}`);
        return { ...tab };
      },
      async query(q = {}) {
        let tabs = [...state.tabs.values()];
        if (q.url) {
          const patterns = [].concat(q.url);
          tabs = tabs.filter((t) => patterns.some((p) => matchesPattern(p, t.url)));
        }
        if (q.windowId !== undefined) tabs = tabs.filter((t) => t.windowId === q.windowId);
        if (q.active !== undefined) tabs = tabs.filter((t) => t.active === q.active);
        return tabs.map((t) => ({ ...t }));
      },
      async remove(ids) {
        for (const id of [].concat(ids)) {
          if (!state.tabs.delete(id)) continue;
          state.pages.delete(id);
          for (const fn of [...state.listeners.tabRemoved]) fn(id, {});
        }
      },
      async sendMessage(tabId, message) {
        const answer = answerFor(tabId);
        if (!answer) throw new Error("Could not establish connection. Receiving end does not exist.");
        return answer(structuredClone(message), state.tabs.get(tabId));
      },
      async captureVisibleTab() {
        return "data:image/png;base64,iVBORw0KGgo=";
      },
      onRemoved: event(state.listeners.tabRemoved),
      onUpdated: event(state.listeners.tabUpdated),
      onCreated: event(state.listeners.tabCreated)
    },
    windows: {
      async create(opts = {}) {
        const id = state.nextWindowId++;
        state.windows.set(id, { id, focused: !!opts.focused, state: opts.state || "normal" });
        let tabs = [];
        if (opts.url) tabs = [await chrome.tabs.create({ url: opts.url, windowId: id, active: true })];
        return { id, tabs };
      },
      async update(id, opts) {
        return { id, ...opts };
      },
      async get(id) {
        return state.windows.get(id) || { id };
      },
      async getLastFocused() {
        return { id: 1, focused: true };
      },
      async remove(id) {
        state.windows.delete(id);
        for (const t of [...state.tabs.values()]) if (t.windowId === id) await chrome.tabs.remove(t.id);
      }
    },
    scripting: {
      async executeScript(opts) {
        state.executeScript.push(opts);
        return [];
      }
    },
    notifications: {
      async create(id, opts) {
        state.notifications.push({ id, ...opts });
        return id;
      },
      async clear() {
        return true;
      },
      onClicked: event(state.listeners.notificationClicked)
    },
    action: {
      async setBadgeText() {},
      async setBadgeBackgroundColor() {}
    },
    sidePanel: {
      async setPanelBehavior() {},
      async open(opts) {
        state.sidePanelOpens.push(opts);
      }
    }
  };

  return { chrome, state };
}

// ---------------------------------------------------------------------------
// Network: files from disk, a programmable backend and OpenAI.
// ---------------------------------------------------------------------------

export function createNetwork() {
  const net = {
    requests: [],
    // (body) => { status, json }
    backend: {
      "/get-item": () => ({ status: 200, json: { code: 404, msg: "not exist" } }),
      "/save-data": () => ({ status: 200, json: { ok: true } })
    },
    // (body, n) => { status, json } — n counts calls from 1
    openai: null,
    openaiCalls: 0
  };

  const response = (status, json) => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    async json() {
      if (json === undefined) throw new Error("not json");
      return structuredClone(json);
    },
    async text() {
      return JSON.stringify(json);
    }
  });

  globalThis.fetch = async (input, opts = {}) => {
    const url = String(input?.url || input);
    if (opts.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });

    if (url.startsWith("file://")) {
      const p = fileURLToPath(url);
      if (!fs.existsSync(p)) return { ok: false, status: 404, statusText: "Not Found", text: async () => "" };
      const buf = fs.readFileSync(p);
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        text: async () => buf.toString("utf8"),
        json: async () => JSON.parse(buf.toString("utf8")),
        arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
      };
    }

    let body = null;
    try {
      body = opts.body ? JSON.parse(opts.body) : null;
    } catch {
      body = opts.body;
    }
    net.requests.push({ url, method: opts.method || "GET", body });

    if (url.startsWith("https://api.openai.com/")) {
      net.openaiCalls++;
      if (!net.openai) throw new Error("no OpenAI answer programmed");
      const out = await net.openai(body, net.openaiCalls);
      if (out instanceof Error) throw out;
      return response(out.status ?? 200, out.json);
    }

    const u = new URL(url);
    if (u.hostname === "localhost" || u.hostname === "127.0.0.1") {
      const route =
        net.backend[`${opts.method || "GET"} ${u.pathname}`] ||
        net.backend[u.pathname] ||
        Object.entries(net.backend).find(([k]) => k.includes(":") && new RegExp(`^${k.replace(/:[a-z]+/g, "[^/]+")}$`).test(u.pathname))?.[1];
      if (!route) return response(404, { error: "no route" });
      const out = await route(body, u, opts);
      if (out instanceof Error) throw out;
      return response(out.status ?? 200, out.json);
    }

    throw new TypeError("Failed to fetch");
  };

  return net;
}

// ---------------------------------------------------------------------------
// The worker
// ---------------------------------------------------------------------------

let instance = 0;

// Imports a fresh copy of background.js. Listeners registered by an earlier
// copy are dropped, as a dead worker's are; storage carries over.
export async function loadWorker(state) {
  for (const list of Object.values(state.listeners)) list.length = 0;
  instance++;
  const url = pathToFileURL(path.join(EXT, "background.js")).href + `?worker=${instance}`;
  await import(url);
  return {
    // The panel's path: the real onMessage listener, which turns a throw
    // into { ok: false, error }.
    call(message) {
      return new Promise((resolve) => {
        const fn = state.listeners.message[0];
        const keep = fn(message, { id: "panel" }, resolve);
        if (keep !== true) resolve(undefined);
      });
    },
    // A message from a content script in a tab.
    fromTab(tabId, message) {
      const tab = state.tabs.get(tabId);
      for (const fn of [...state.listeners.message]) fn(structuredClone(message), { tab: { ...tab } }, () => {});
    },
    async fireAlarm(name) {
      for (const fn of [...state.listeners.alarm]) await fn({ name, scheduledTime: Date.now() });
    }
  };
}

// The worker logs every request in full; tests read results, not logs.
export function quiet() {
  console.log = () => {};
  console.warn = () => {};
}

// ---------------------------------------------------------------------------
// Boards and postings
// ---------------------------------------------------------------------------

// A board tab: answers PING and START_STREAM like a content script, then
// streams the cards it has for the searched title and reports its harvest
// complete. `cards(title)` gives the cards for a title.
export function fakeBoards(state, worker, { cards, delayMs = 5, signedOut = false, blocked = () => null } = {}) {
  const streams = [];
  const previous = state.pageFor;
  state.pageFor = (url, tab) => {
    if (url.includes("/posting/")) return previous(url, tab);
    return (message, t) => {
      switch (message.type) {
        case "PING":
          return { ok: true, url: t.url };
        case "START_STREAM": {
          const title = message.options?.searchTitle || "";
          streams.push({ tabId: t.id, url: t.url, title });
          const list = cards(title, message.options?.source) || [];
          setTimeout(async () => {
            for (const card of list) {
              worker().fromTab(t.id, { type: "JOB_FOUND", job: card });
              await sleep(delayMs);
            }
            worker().fromTab(t.id, {
              type: "FEED_STATUS",
              status: { harvestComplete: true, signedOut, total: list.length, blocked: blocked(title, message.options?.source) }
            });
          }, delayMs);
          return { ok: true, total: 0, url: t.url };
        }
        case "STOP_STREAM":
        case "ACCEPTED":
        case "FORGET":
          return { ok: true };
        default:
          return undefined;
      }
    };
  };
  return streams;
}

// Posting pages: a tab opened on a /posting/ URL answers SCRAPE_DETAIL with a
// description. `hold` can return a promise that never settles, to leave a
// worker stuck mid-read.
export function fakePostings(state, { description = "Build data pipelines in Python and Kafka. Fully remote.", hold = null, apply = null } = {}) {
  const reads = [];
  const previous = state.pageFor;
  state.pageFor = (url, tab) => {
    if (!url.includes("/posting/")) return previous(url, tab);
    return (message, t) => {
      if (message.type === "PING") return { ok: true };
      // What applylink.js would say about the posting's Apply control.
      if (message.type === "FIND_APPLY") return apply ? { ok: true, ...apply(t.url) } : undefined;
      if (message.type === "SCRAPE_DETAIL") {
        reads.push(t.url);
        const answer = {
          ok: true,
          url: t.url,
          ready: true,
          isLinkedIn: false,
          descriptionHtml: `<p>${description}</p>`,
          descriptionText: description,
          descriptionFound: true,
          workplace: []
        };
        const held = hold?.(t.url);
        return held ? held.then(() => answer) : answer;
      }
      return undefined;
    };
  };
  return reads;
}

export function card(source, n, title, company = `Company ${n}`) {
  const href = `https://${source}.example/posting/${n}`;
  return { key: href, href, title, company, source, region: "EU", location: "Remote", workplace: ["Remote"], index: n };
}

// An answer the builder accepts, in the default prompt's form.
export function modelAnswer({ bullets = 3, extra = {} } = {}) {
  const resume = {
    CONTACT: ["Ana Pop", "Senior Software Engineer", "Bucharest, Romania", "+40 700 000 000", "ana@example.com", "https://linkedin.com/in/ana"],
    SUMMARY: "Engineer.",
    SKILLS: ["Languages: Python, Go"],
    EXPERIENCE: [["Acme", "Senior Engineer", "Bucharest", "2020 – Present", ...Array.from({ length: bullets }, (_, i) => `Did thing ${i + 1}`)]],
    CERTIFICATIONS: [],
    EDUCATION: [["Politehnica", [["BSc", "Computer Science"]], "2014"]],
    ...extra
  };
  return `const resume = ${JSON.stringify(resume, null, 2)};\nconst coverletter = "Dear team, I would like to apply.";`;
}

export function openaiReturning(text, usage = { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }) {
  return (body) => ({ status: 200, json: { model: body.model, choices: [{ message: { content: typeof text === "function" ? text(body) : text } }], usage } });
}

// Saved profiles as the panel's Save as stores them.
export function profile(region, extra = {}) {
  return {
    model: "gpt-4o-mini",
    countryName: region === "EU" ? "Romania" : "USA",
    applicant: region === "EU" ? "ana" : "sam",
    resumeStyle: "DE-1",
    region,
    masterResume: "Ana Pop — engineer at Acme since 2020, Python, Kafka, Spark.",
    fixedSummary: "",
    prompt: "Write the resume.",
    ...extra
  };
}
