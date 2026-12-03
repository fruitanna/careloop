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

console.log(`\n${passed} passed, ${failures.length} failed.`);
if (failures.length) process.exit(1);
