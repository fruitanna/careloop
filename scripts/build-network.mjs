// Builds careloop.network.json from careloop.hocon, the way the agentify
// build does for the reference sites: the published artifact is the same
// content in resolved JSON form, placeholders left in place for the
// runtime to expand at load.
//
//   node scripts/build-network.mjs           writes careloop.network.json
//   node scripts/build-network.mjs --check   only reports problems

import { readFileSync, writeFileSync } from "node:fs";
import { parseHocon } from "../runtime/hocon.js";

const root = new URL("../", import.meta.url);
const hoconPath = new URL("careloop.hocon", root);
const jsonPath = new URL("careloop.network.json", root);
const checkOnly = process.argv.includes("--check");

const network = parseHocon(readFileSync(hoconPath, "utf8"));

const problems = [];
if (!network.metadata?.description) problems.push("metadata.description is missing");
if (!Array.isArray(network.tools) || !network.tools.length) problems.push("tools is missing or empty");
const names = new Set();
for (const tool of network.tools || []) {
  if (!tool.name) problems.push("an agent has no name");
  if (names.has(tool.name)) problems.push(`duplicate agent name ${tool.name}`);
  names.add(tool.name);
  if (!tool.function?.description) problems.push(`${tool.name} has no function.description`);
}
for (const tool of network.tools || []) {
  for (const ref of tool.tools || []) {
    if (typeof ref === "string" && !ref.startsWith("http") && !ref.startsWith("website_") && !names.has(ref)) {
      problems.push(`${tool.name} lists unknown tool ${ref}`);
    }
  }
}

if (problems.length) {
  console.error(`build-network: ${problems.length} problem(s):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}

if (checkOnly) {
  console.log("build-network: careloop.hocon parses and its agents resolve. (check only)");
} else {
  writeFileSync(jsonPath, `${JSON.stringify(network, null, 2)}\n`);
  console.log(`build-network: wrote careloop.network.json (${network.tools.length} agents).`);
}
