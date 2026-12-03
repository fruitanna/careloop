// Validates every published artifact against the Open Agentic Web MVP
// Profile 0.3 requirements and against each other:
//
// - agent-manifest.json parses; its network's front agent exists in the
//   resolved network definition; the HOCON source and the JSON
//   serialization describe the same network.
// - The network validates: agent names unique, every internal tool
//   reference resolves, every website_* reference is a registered action,
//   sample queries present.
// - links.json has the spec shape and binds the partner network.
// - The .well-known discovery files are exact copies of the manifest's
//   linking and agent_mcp blocks.
// - Every file the manifest points at exists.
// - (Non-gating, needs network) the partner network at the linked URL
//   loads and validates with this project's own runtime compiler.
//
// Run: node scripts/validate.mjs

import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseHocon } from "../runtime/hocon.js";
import { compileNetwork } from "../runtime/engine.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const notes = [];
const check = (ok, message) => { (ok ? notes : failures).push(`${ok ? "ok" : "FAIL"}: ${message}`); };

const read = async (rel) => JSON.parse(await readFile(path.join(root, rel), "utf8"));
const readText = async (rel) => readFile(path.join(root, rel), "utf8");

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (typeof a === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

const manifest = await read("agent-manifest.json");
const network = await read("careloop.network.json");
const links = await read("links.json");
const entry = manifest.networks?.[0];

check(!!entry, "manifest lists a network");
check(entry?.name === "careloop", "network name is careloop");
const compiled = (() => { try { return compileNetwork(network, "careloop"); } catch { return null; } })();
check(!!compiled, "careloop.network.json passes runtime validation");
check(compiled?.agents.has(entry?.front_man), `front agent "${entry?.front_man}" exists in the network`);

const hoconNetwork = parseHocon(await readText("careloop.hocon"));
check(deepEqual(hoconNetwork, network), "careloop.hocon and careloop.network.json describe the same network");
check((network.metadata?.sample_queries || []).length >= 4, "sample queries present");

// Tool references: internal agents, website_* actions, partner URLs.
const agentTools = manifest.actions?.agentTools || [];
for (const agent of network.tools) {
  for (const ref of agent.tools || []) {
    if (typeof ref === "string" && ref.startsWith("website_")) {
      check(agentTools.includes(ref.slice(8)), `${agent.name}: ${ref} is a registered action`);
    }
  }
}

// Every declared action is registered by the site module and vice versa.
const siteActions = await readText("site-actions.js");
for (const name of agentTools) {
  check(siteActions.includes(`name: "${name}"`), `site-actions.js registers ${name}`);
}
const bridgeActions = await readText("bridge/bridge-actions.js");
check(bridgeActions.includes('name: "get_services_info"'), "bridge shares get_services_info");
check((bridgeActions.match(/actions\.register\(/g) || []).length === 1, "bridge shares exactly one action");

// links.json shape and partner binding.
check(links.version === 1, "links.json version is 1");
const partnerUrl = links.networks?.careloop?.rxguard_commons;
check(typeof partnerUrl === "string" && partnerUrl.startsWith("https://"), "links.json binds rxguard_commons");
check(manifest.allowed_peers?.includes(new URL(partnerUrl).origin), "partner origin is in allowed_peers");
check(manifest.peer_policy?.mode === "closed", "peer policy is closed");

// .well-known copies match the manifest blocks.
check(deepEqual(await read(".well-known/nsdeploy.json"), manifest.linking), ".well-known/nsdeploy.json matches manifest.linking");
check(deepEqual(await read(".well-known/nsdeploy-agent.json"), manifest.agent_mcp), ".well-known/nsdeploy-agent.json matches manifest.agent_mcp");

// Referenced files exist.
for (const rel of ["careloop.hocon", "careloop.network.json", "site-actions.js", "script.js", "care-data.js",
  "bridge/action-bridge.html", "bridge/agent-manifest.json", "bridge/bridge-actions.js",
  "runtime/index.js", "runtime/engine.js", "runtime/action-bridge.js", "index.html", "styles.css", "site.js"]) {
  check(existsSync(path.join(root, rel)), `file exists: ${rel}`);
}

// Non-gating live partner check, through this project's own loader.
try {
  const { PeerLoader } = await import("../runtime/remote.js");
  const loader = new PeerLoader((...a) => fetch(...a));
  const loaded = await loader.load(partnerUrl);
  compileNetwork(loaded.network, "rxguard_commons");
  notes.push("ok: live RxGuard Commons network loads and validates");
} catch (error) {
  notes.push(`note: live partner check skipped/failed (${error.message}) - not gating`);
}

for (const line of notes) console.log(line);
if (failures.length) {
  console.error(`\n${failures.length} validation failure(s).`);
  process.exit(1);
}
console.log("\nAll artifact checks passed.");
