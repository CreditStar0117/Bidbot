// Work nothing is waiting for: an alarm's callback and the first look at what
// a worker inherited start async chains with no caller to catch them. A
// rejection in one used to land on chrome://extensions as "Uncaught (in
// promise) Error: No SW" — Chrome's way of saying the worker was taken down
// mid-call, which is what reloading the extension does — and sit there until
// someone cleared it.
//
// These check that such a chain reports itself and nothing escapes.
import assert from "node:assert/strict";
import { test, done, createChrome, loadWorker, profile } from "./harness.mjs";

// Every rejection no one handled, so the assertions can be about real escapes
// rather than about console noise.
const escaped = [];
process.on("unhandledRejection", (reason) => escaped.push(String(reason?.message || reason)));

// The worker's own reporting, captured rather than printed.
const notes = [];
const warnings = [];
const realLog = console.log;
const realWarn = console.warn;
const realError = console.error;
console.log = (...a) => notes.push(a.join(" "));
console.warn = (...a) => warnings.push(a.join(" "));
console.error = () => {};

const { chrome, state } = createChrome();
globalThis.chrome = chrome;
state.local.profile = { ...profile("EU"), apiKey: "sk-test" };

// A run the worker thinks it is owed, so the alarm has something to resume.
state.session.run = { active: true, visitEnabled: true, saveEnabled: true };

const worker = await loadWorker(state);

// Chrome's wording when the worker a call was talking to has gone.
const noSW = () => Object.assign(new Error("No SW"), { name: "Error" });

const settle = () => new Promise((r) => setTimeout(r, 50));

await test("the worker going away mid-alarm is noted, not thrown", async () => {
  notes.length = 0;
  warnings.length = 0;
  escaped.length = 0;
  // resumeRun's first read is of the session store; it fails the way a
  // torn-down worker's does.
  const get = chrome.storage.session.get;
  chrome.storage.session.get = () => Promise.reject(noSW());
  try {
    await worker.fireAlarm("run-watchdog");
    await settle();
  } finally {
    chrome.storage.session.get = get;
  }
  assert.deepEqual(escaped, [], "nothing should reach chrome://extensions");
  assert.ok(
    notes.some((n) => n.includes("taken down") && n.includes("No SW")),
    `expected a teardown note, got ${JSON.stringify(notes)}`
  );
  assert.deepEqual(warnings, [], "a teardown is not a fault");
});

await test("a real failure in the same place is a warning that names it", async () => {
  notes.length = 0;
  warnings.length = 0;
  escaped.length = 0;
  const get = chrome.storage.session.get;
  chrome.storage.session.get = () => Promise.reject(new Error("the database is locked"));
  try {
    await worker.fireAlarm("run-watchdog");
    await settle();
  } finally {
    chrome.storage.session.get = get;
  }
  assert.deepEqual(escaped, [], "nothing should reach chrome://extensions");
  assert.ok(
    warnings.some((w) => w.includes("resuming the run") && w.includes("the database is locked")),
    `expected a named warning, got ${JSON.stringify(warnings)}`
  );
});

await test("the schedule alarm is guarded the same way", async () => {
  notes.length = 0;
  warnings.length = 0;
  escaped.length = 0;
  const get = chrome.storage.local.get;
  chrome.storage.local.get = () => Promise.reject(noSW());
  try {
    await worker.fireAlarm("plan-slot");
    await settle();
  } finally {
    chrome.storage.local.get = get;
  }
  assert.deepEqual(escaped, [], "nothing should reach chrome://extensions");
  assert.ok(
    notes.some((n) => n.includes("schedule check") && n.includes("taken down")),
    `expected a teardown note for the schedule, got ${JSON.stringify(notes)}`
  );
});

console.log = realLog;
console.warn = realWarn;
console.error = realError;
done();
