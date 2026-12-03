// End-to-end tests for the CareLoop runtime, in Node, with no network:
// a fetch stub serves this project from disk at http://careloop.test/ and
// serves the RxGuard fixture at the real partner URL, so the shipped
// configuration (careloop.hocon, links.json, allowed_peers) is exercised
// exactly as published. The engine runs the built-in local planner, the
// same zero-setup mode a judge gets.
//
// Run: node tests/run-tests.mjs

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Engine, compileNetwork } from "../runtime/engine.js";
import { ActionRegistry } from "../runtime/actions.js";
import { App } from "../script.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureRoot = path.join(root, "tests", "fixtures", "partner");
const PARTNER_PREFIX = "https://ihnpop.github.io/rxguard-commons/";

let passed = 0;
const failures = [];
function assert(condition, label, extra = "") {
  if (condition) { passed++; console.log(`ok: ${label}`); }
  else { failures.push(label); console.error(`FAIL: ${label} ${extra}`); }
}

async function serveFile(baseDir, rel) {
  try {
    const text = await readFile(path.join(baseDir, rel), "utf8");
    return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) };
  } catch {
    return { ok: false, status: 404, text: async () => "not found", json: async () => { throw new Error("404"); } };
  }
}

async function fetchStub(url) {
  const u = String(url);
  if (u.startsWith(PARTNER_PREFIX)) return serveFile(fixtureRoot, decodeURIComponent(u.slice(PARTNER_PREFIX.length)));
  if (u.startsWith("http://careloop.test/")) return serveFile(root, decodeURIComponent(u.slice("http://careloop.test/".length)));
  throw new Error(`Tests must not fetch ${u}`);
}

const storage = {
  data: new Map(),
  getItem(k) { return this.data.has(k) ? this.data.get(k) : null; },
  setItem(k, v) { this.data.set(k, String(v)); },
  removeItem(k) { this.data.delete(k); },
};

const consentLog = [];
let confirmAnswer = true;
const engine = new Engine({
  baseUrl: "http://careloop.test/",
  fetchImpl: fetchStub,
  storage,
  importModule: (url) => import(pathToFileURL(path.join(root, new URL(url).pathname)).href),
  hooks: {
    onConsent: async (info) => { consentLog.push(info); return "allow"; },
    onActionConfirm: async () => confirmAnswer,
  },
});

await engine.boot();
assert(engine.mode === "local", "boots in local (no-key) mode");
assert(engine.top.frontMan === "care_coordinator", "front agent is care_coordinator");
assert(engine.actions.catalog({ base: engine.baseUrl, network: "careloop" }).length === 8, "8 local actions registered");

// --- Turn 1: overview ---
let answer = await engine.runTurn("How is Margaret doing this week?");
assert(/runs out|refill|appointments/i.test(answer), "overview summarizes medicines and appointments", answer.slice(0, 200));

// --- Turn 2: refill, confirmation declined ---
confirmAnswer = false;
const versionBefore = App.page.version;
answer = await engine.runTurn("Please request a refill for metformin.");
assert(App.page.version === versionBefore, "declined refill changes nothing");
assert(App.page.checkRefill({ medicationId: "metformin" }).ok, "metformin still refillable after decline");
assert(/declined at the confirmation/i.test(answer), "declined refill is reported honestly", answer.slice(0, 200));

// --- Turn 3: refill, confirmation accepted ---
confirmAnswer = true;
answer = await engine.runTurn("Please request a refill for metformin.");
assert(!App.page.checkRefill({ medicationId: "metformin" }).ok, "accepted refill is recorded");
assert(/Metformin: refill requested from Hartley Pharmacy/i.test(answer), "accepted refill names the pharmacy", answer.slice(0, 240));

// --- Turns 4-5: appointment offer, then pick and book ---
answer = await engine.runTurn("Margaret needs a blood test next week.");
assert(/\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\]/.test(answer), "slot offer lists dated slots", answer.slice(0, 300));
const appointmentsBefore = App.page.getState().appointments.length;

// --- Turn 4b: an explicit ISO date in the visitor's words must win over
// the fuzzy slot match (regression: "Book 2026-12-05 08:00" used to book
// the first 08:00 slot on the list, Dec 4). Book the 2nd listed slot by
// its own date and time, and check the diary got that date.
{
  const offered = [...answer.matchAll(/\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})\]/g)];
  assert(offered.length >= 2, "offer lists at least two slots for the date test", answer.slice(0, 200));
  const [, date, time] = offered[1];
  const before = App.page.getState().appointments.length;
  answer = await engine.runTurn(`Book ${date} ${time}`);
  assert(new RegExp(`Booked: Blood test, .* at ${time}`).test(answer), "explicit-date booking is confirmed", answer.slice(0, 240));
  const booked = App.page.getState().appointments.find((a) => a.date === date && a.time === time);
  assert(!!booked, `explicit-date booking lands on ${date} (not the first slot of the day)`, JSON.stringify(App.page.getState().appointments.map((a) => `${a.date} ${a.time}`)));
  assert(App.page.getState().appointments.length === before + 1, "explicit-date booking adds one appointment");
}
answer = await engine.runTurn("The first one, please.");
assert(/Booked:/.test(answer), "picked slot is booked", answer.slice(0, 240));
assert(App.page.getState().appointments.length === appointmentsBefore + 2, "booking appears in page state (after the explicit-date booking above)");

// --- Turn 5b: accept the offered ride, which lands on the care plan ---
{
  const tasksBefore = App.page.getState().planTasks.length;
  answer = await engine.runTurn("Yes please.");
  assert(App.page.getState().planTasks.length === tasksBefore + 1, "accepted ride is added to the care plan");
  assert(/ride is on the care plan/i.test(answer), "ride confirmation is reported", answer.slice(0, 200));
}

// --- Simulated partner bridge ---
// In a browser, Engine.registerRemoteActions loads the peer's bridge
// page and registers the actions it exposes under the peer's scope.
// Node has no document, so the suite registers the same read the real
// RxGuard bridge exposes (check_drug_interactions, availability
// "bridge", callerOrigins "*"), with an executor returning the shape
// its audit returns. The peer's own agents then reach it through the
// registry - the path the dropped-argument bug broke: the real
// interaction_auditor declares a `medications` parameter, and agent
// delegation used to forward only `request`, so the auditor was handed
// an empty string and its check was called with medications: [].
const bridgeCalls = [];
engine.actions.register(
  { base: PARTNER_PREFIX, network: "rxguard_commons", origin: "https://ihnpop.github.io" },
  {
    name: "check_drug_interactions",
    description: "Audit a list of medication names for deterministic drug-drug interactions, therapeutic duplications, and spacing conflicts. Returns severity levels and official citations without accessing any private patient profile.",
    inputSchema: {
      type: "object",
      properties: { medications: { type: "array", minItems: 1, maxItems: 20, items: { type: "string", minLength: 2, maxLength: 60 } } },
      required: ["medications"],
      additionalProperties: false,
    },
    effect: "read",
    availability: "bridge",
    callerOrigins: ["*"],
  },
  async (args) => {
    bridgeCalls.push(args);
    return {
      overallStatus: "CAUTION_OR_SPACING_NEEDED",
      counts: { contraindicated: 0, major: 0, moderate: 2, minor: 0 },
      interactions: [
        { drugs: ["ibuprofen", "lisinopril"], severity: "MODERATE", note: "Ibuprofen can raise blood pressure and reduce the effect of lisinopril." },
        { drugs: ["ibuprofen", "metformin"], severity: "MODERATE", note: "Ibuprofen can reduce kidney function; while kidneys are under strain, metformin can build up in the body." },
      ],
      duplications: [],
      disclaimer: "Informational evidence from curated rules only.",
    };
  },
);

// --- Turn 6: safety check with the partner network ---
consentLog.length = 0;
answer = await engine.runTurn("Is ibuprofen safe with Margaret's current medicines?");
assert(consentLog.some((c) => c.peerOrigin === "https://ihnpop.github.io"), "consent was requested before contacting the partner");
assert(/ibuprofen/i.test(answer) && /caution|kidney|blood pressure|bleeding/i.test(answer), "safety answer reports real findings", answer.slice(0, 400));
assert(/RxGuard|independent/i.test(answer), "safety answer credits the independent check", answer.slice(0, 400));
// Regression: the peer's front agent delegates to an internal auditor, and
// the local planner used to ignore delegated agents' text replies, so it
// re-delegated on every step until "I used up my steps...".
assert(!/used up my steps/i.test(answer), "partner check completes instead of exhausting its steps", answer.slice(0, 400));
assert(/blood pressure/i.test(answer), "partner check's own findings are relayed", answer.slice(0, 400));
// Regression (dropped delegation arguments): the bridge check must
// actually run, with the medicines the auditor was delegated - on the
// broken dispatch it was never called (empty medications failed
// validation first) and the failure was misreported as a declined or
// skipped request.
assert(bridgeCalls.length === 1, "partner bridge check ran exactly once", `calls: ${bridgeCalls.length}`);
assert(Array.isArray(bridgeCalls[0]?.medications) && bridgeCalls[0].medications.length >= 4
  && bridgeCalls[0].medications.some((m) => /ibuprofen/i.test(m)),
  "bridge check received the delegated medications", JSON.stringify(bridgeCalls[0] || null));
assert(/Independent check from RxGuard Commons/.test(answer), "completed partner check carries the independent-check label", answer.slice(0, 400));
assert(!/did not complete an independent check/i.test(answer), "completed partner check is not misreported as no-answer", answer.slice(0, 400));

// --- Turn 6b: a failing confirmation must be reported honestly, never as
// a success (regression: a failed refill was answered "The refills are
// sorted."). The confirm hook throws here, as a broken dialog would.
{
  const vBefore = App.page.version;
  engine.onActionConfirm = async () => { throw new Error("dialog failed"); };
  answer = await engine.runTurn("Please request a refill for lisinopril.");
  engine.onActionConfirm = async () => confirmAnswer;
  assert(App.page.version === vBefore, "failed refill changes nothing");
  assert(!/refill requested|refills are sorted/i.test(answer), "failed refill is not reported as success", answer.slice(0, 240));
  assert(/did not complete|did not go through|could not be sent|not complete/i.test(answer), "failed refill is reported honestly", answer.slice(0, 240));
}

// --- Turn 7: shopping list ---
answer = await engine.runTurn("Build this week's shopping list.");
{
  const list = App.page.getState().shoppingList;
  assert(!!list && (list.grocery.length + list.pharmacy.length) > 0, "shopping list is built in page state");
}
assert(/shopping/i.test(answer), "shopping answer confirms the list", answer.slice(0, 200));

// --- Turn 8: something CareLoop cannot do ---
answer = await engine.runTurn("Can you book Margaret a flight to London next month?");
assert(/can'?t|cannot|not able|outside|don'?t/i.test(answer), "out-of-scope request is refused plainly", answer.slice(0, 240));
assert(App.page.getState().appointments.length === appointmentsBefore + 2, "refusal changed no state");

// --- Validation rejects bad networks ---
assertThrows(() => compileNetwork({ tools: [
  { name: "a", function: { description: "x" }, tools: [] },
  { name: "a", function: { description: "y" }, tools: [] },
] }), "duplicate agent names are rejected");
assertThrows(() => compileNetwork({ tools: [
  { name: "a", function: { description: "x" }, tools: ["ghost"] },
] }), "unknown agent references are rejected");
assertThrows(() => compileNetwork({ tools: [] }), "empty networks are rejected");

// --- Budgets stop runaway execution ---
{
  const budget = { startedAt: Date.now(), invocations: 0, remoteCalls: 0,
    limits: { maxDepth: 0, maxInvocations: 24, maxRemoteCalls: 4, timeoutMs: 90000 } };
  let threw = false;
  try { await engine.invokeAgent(engine.top, "care_coordinator", "hello", budget, 1, null); } catch { threw = true; }
  assert(threw, "depth budget stops deep call chains");
}
{
  const budget = { startedAt: Date.now(), invocations: 0, remoteCalls: 0,
    limits: { maxDepth: 5, maxInvocations: 0, maxRemoteCalls: 4, timeoutMs: 90000 } };
  let threw = false;
  try { await engine.invokeAgent(engine.top, "care_coordinator", "hello", budget, 0, null); } catch { threw = true; }
  assert(threw, "invocation budget stops runaway turns");
}

// --- Action registry schema discipline ---
{
  const registry = new ActionRegistry();
  let threw = false;
  try {
    registry.register({ base: "http://x/", network: "n" }, {
      name: "bad name!", description: "x", inputSchema: { type: "object", properties: {} },
      effect: "read", availability: "local-only", execute: () => ({}),
    });
  } catch { threw = true; }
  assert(threw, "invalid action names are rejected at registration");
}

function assertThrows(fn, label) {
  let threw = false;
  try { fn(); } catch { threw = true; }
  assert(threw, label);
}

// --- Chat confirmation through the REAL site.js dialog path ---
// reviewActions is the confirm hook the browser chat installs on the
// engine; it words its dialog from App.page.checkRefill / checkBooking.
// A stub document lets the suite drive the real function in Node: the
// dialog it builds is a tree of stub elements and the test clicks its
// buttons. (Regression: site.js once imported script.js as a module
// namespace, so App.page was undefined and every chat refill and
// booking crashed inside this hook - "Cannot read properties of
// undefined (reading 'checkRefill')" - while the dashboard, which never
// uses this hook, kept working and hid the divergence.)
class FakeEl {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.listeners = {};
    this.className = "";
    this.textContent = "";
    this.tabIndex = 0;
    this.open = false;
    this.returnValue = "";
  }
  append(...kids) { for (const kid of kids) { kid.parent = this; this.children.push(kid); } }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  click() { for (const fn of this.listeners.click || []) fn({ target: this }); }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; for (const fn of this.listeners.close || []) fn({ target: this }); }
  remove() {
    this.removed = true;
    if (this.parent) {
      const at = this.parent.children.indexOf(this);
      if (at >= 0) this.parent.children.splice(at, 1);
      this.parent = null;
    }
  }
  find(pred) {
    if (pred(this)) return this;
    for (const child of this.children) {
      const hit = child.find?.(pred);
      if (hit) return hit;
    }
    return null;
  }
}
const fakeBody = new FakeEl("body");
globalThis.document = {
  createElement: (tag) => new FakeEl(tag),
  body: fakeBody,
  querySelector: () => null,
  querySelectorAll: () => [],
  baseURI: "http://careloop.test/",
};
const { reviewActions } = await import("../site.js");

async function clickReviewButton(wantConfirm) {
  for (let i = 0; i < 300; i++) {
    const dialog = fakeBody.find((el) => el.className === "cl-review" && el.open);
    if (dialog) {
      const button = dialog.find((el) => wantConfirm ? el.className === "primary" : el.textContent === "Not now");
      if (button) { button.click(); return true; }
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  return false;
}

const chatEngine = new Engine({
  baseUrl: "http://careloop.test/",
  fetchImpl: fetchStub,
  storage,
  importModule: (url) => import(pathToFileURL(path.join(root, new URL(url).pathname)).href),
  hooks: { onConsent: async () => "allow", onActionConfirm: async () => true },
});
await chatEngine.boot();
chatEngine.onActionConfirm = (items) => reviewActions(items);

// Chat refill, dialog accepted.
App.page.reset();
{
  const turn = chatEngine.runTurn("Please request a refill for metformin.");
  const clicked = await clickReviewButton(true);
  const text = await turn;
  assert(clicked, "chat refill opens the real site.js confirmation dialog");
  assert(!App.page.checkRefill({ medicationId: "metformin" }).ok, "chat refill (accepted in dialog) is recorded");
  assert(/refill requested/i.test(text), "chat refill (accepted in dialog) is reported", text.slice(0, 240));
}
// Chat refill, dialog declined.
App.page.reset();
{
  const vBefore = App.page.version;
  const turn = chatEngine.runTurn("Please request a refill for metformin.");
  const clicked = await clickReviewButton(false);
  const text = await turn;
  assert(clicked, "chat refill (decline) opens the real site.js confirmation dialog");
  assert(App.page.version === vBefore && App.page.checkRefill({ medicationId: "metformin" }).ok, "chat refill (declined in dialog) changes nothing");
  assert(/declined at the confirmation/i.test(text), "chat refill (declined in dialog) is reported honestly", text.slice(0, 240));
}
// Chat booking, dialog accepted.
App.page.reset();
{
  await chatEngine.runTurn("Margaret needs a blood test next week.");
  const before = App.page.getState().appointments.length;
  const turn = chatEngine.runTurn("The first one, please.");
  const clicked = await clickReviewButton(true);
  const text = await turn;
  assert(clicked, "chat booking opens the real site.js confirmation dialog");
  assert(/Booked:/.test(text), "chat booking (accepted in dialog) is confirmed", text.slice(0, 240));
  assert(App.page.getState().appointments.length === before + 1, "chat booking (accepted in dialog) appears in page state");
}
delete globalThis.document;

console.log(`\n${passed} passed, ${failures.length} failed.`);
if (failures.length) process.exit(1);
