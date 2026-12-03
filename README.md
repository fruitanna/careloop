# CareLoop — a family care desk on the Open Agentic Web

CareLoop coordinates one older parent's week of care — medication refills,
clinic appointments, the shopping list and a shared family care plan — with
a small network of cooperating agents that runs **entirely in the visitor's
browser**. It is a complete, self-contained implementation of the Open
Agentic Web **MVP Profile 0.3** (`nsdeploy` protocol family): it publishes a
conforming agent network, ships the browser runtime that executes it, acts
on its own page through registered site actions, calls a partner site's
network with consent, and shares one of its own actions with other agent
sites through an action bridge.

The demo persona (Margaret Doyle, 78) and all her data are fictional and
live only in the page. Nothing here is medical advice.

## Run it

Any static host works — there is no backend and no build step for the site
itself:

```sh
python3 -m http.server 8000
# open http://localhost:8000/
```

Or publish the folder as-is (GitHub Pages: Settings → Pages → deploy from
branch, root folder).

**Zero setup:** with no configuration, a built-in deterministic planner
runs the agents locally — the full demo flow (refills, booking, safety
check with the partner, shopping list) works with no API key and nothing
leaving the browser. Optionally, a visitor can open **AI model settings**
in the assistant and supply their own OpenAI-compatible provider key; the
same network then runs on a real LLM. Keys are stored only in that
browser's local storage and are sent only to the chosen provider — never
to partner sites.

## Try it

Click a suggestion chip, or type:

- “How is Margaret doing this week?”
- “Is ibuprofen safe with Margaret's current medicines?” — local check,
  then a consent card, then an independent check from **RxGuard Commons**.
- “Please request a refill for metformin.” — watch the confirmation dialog;
  declining changes nothing.
- “Margaret needs a blood test next week.” — then “The first one, please.”
- “Build this week's shopping list.”
- “Can you book Margaret a flight to London?” — a plain refusal.

Open “Agents working for you” under the chat to see which agents ran, which
actions were confirmed, and which origins were contacted.

## How it maps to the spec

| Spec piece (MVP Profile 0.3) | In this project |
| --- | --- |
| Agent manifest | `agent-manifest.json` (networks, llm_router, allowed_peers, peer_policy, brand/theme, linking, agent_mcp, deployment, actions) |
| Network definition (Neuro SAN data model) | `careloop.hocon` (authored source) and `careloop.network.json` (its resolved JSON serialization — the manifest points at the JSON; the runtime parses both formats) |
| Front agent + specialists | `care_coordinator` → `medication_agent`, `schedule_agent`, `errands_agent` |
| Site actions | `site-actions.js` registers 8 actions (reads, writes, and two irreversible ones with confirmation dialogs + `expectedVersion` checks); only names in `actions.agentTools` become `website_*` tools |
| Partner linking | `links.json` binds `rxguard_commons` → `https://ihnpop.github.io/rxguard-commons/rxguard_commons`; the partner origin is the only entry in `allowed_peers` under a closed peer policy |
| Peer protocol (§3.2) | `runtime/remote.js` + `runtime/engine.js`: fetch peer manifest, exact name match, validate, consent card (first 140 characters of the request), peer runs locally on the caller's router, no private context crosses |
| Action bridge (`nsdeploy-actions-v1`) | `bridge/action-bridge.html` + `runtime/action-bridge.js` serve one shared read (`get_services_info`, public facts only, `callerOrigins: ["*"]`); `runtime/remote.js` is the matching client used when CareLoop calls a partner's shared actions |
| Discovery copies | `.well-known/nsdeploy.json`, `.well-known/nsdeploy-agent.json` |
| BYOK / router config | `runtime/byok.js` + the settings panel in `runtime/index.js` (provider presets, key stays in origin storage) |
| Bounded execution | per-message limits: 24 agent invocations, 4 partner calls (1 per partner), depth 5, 90 s; finite `max_steps` per agent |
| MCP | `agent-mcp.json` honestly declares `available: false` for this static bundle; the runtime includes a minimal MCP client for networks that list MCP tools |

## Layout

```
index.html / styles.css / site.js   the product page and its assistant mount
script.js / care-data.js            page state, business rules, demo data
site-actions.js                     the 8 registered site actions
careloop.hocon                      network source (4 agents)
careloop.network.json               resolved network definition
scripts/build-network.mjs           regenerates the JSON from the HOCON (--check verifies)
agent-manifest.json / links.json    discovery + partner linking
.well-known/                        discovery copies of linking / agent_mcp
bridge/                             action bridge page + shared actions
runtime/                            the browser runtime (engine, LLM client,
                                    local planner, peer loader, bridge
                                    client + server, action registry, BYOK)
scripts/validate.mjs                artifact conformance checks
tests/run-tests.mjs                 end-to-end demo-flow tests (Node, offline)
tests/fixtures/partner/             a local RxGuard-shaped fixture for tests
```

## Verify

```sh
node scripts/build-network.mjs --check   # HOCON and JSON agree
node scripts/validate.mjs                # artifact conformance (+ live partner load)
node tests/run-tests.mjs                 # 27 end-to-end assertions, offline
```

## License & attribution

All code in this project is original, written for this challenge entry
(MIT-style reuse is fine with attribution). It implements the Open Agentic
Web MVP Profile 0.3 published by Cognizant AI Labs
(github.com/cognizant-ai-labs/agentic-web). The partner network, RxGuard
Commons, is a separate site by its own author, linked — not copied — via
`links.json`.
