# Devpost submission draft — Cognizant Open Agentic Web Challenge

> Everything below is ready to paste into the Devpost submission form.
> Fields marked [PARENT] are filled in at submission time (live URL,
> video link, screenshots — see SUBMISSION_CHECKLIST.md).

## Project name

CareLoop

## Tagline

The family care desk that other agents can call: a small network of
browser agents that coordinates an older parent's medicines, appointments,
shopping and care plan — and cross-checks medicine safety with an
independent agent site, with your consent.

## Elevator pitch (short description)

CareLoop turns a family care page into an Open Agentic Web site. Four
cooperating agents — a care coordinator plus medication, schedule and
errands specialists — run entirely in the visitor's browser, act on the
page through registered site actions, and interoperate with another
agent site (RxGuard Commons) for independent medication-safety checks.
Refills and bookings are irreversible actions: they always ask first.
It works with zero setup — a built-in planner runs the agents locally —
and a visitor's own AI key can take over the same network, unchanged.

## Full description

### The problem

Millions of adults quietly coordinate care for an ageing parent: five
medicines on different refill cycles, clinic appointments across the
month, a diet-aware shopping list, lifts, check-ins, a dozen small tasks
scattered across notebooks, pharmacy apps and family group chats. The
information exists; the coordination is the burden — and the stakes of a
mistake (a missed refill, a medicine that clashes) are real.

### What CareLoop does

CareLoop is a working care-coordination desk for one fictional parent,
Margaret Doyle, 78 (hypertension, type 2 diabetes, knee arthritis,
penicillin allergy). A family member asks in plain language, and a small
network of agents does the legwork end-to-end:

- **“How is Margaret doing this week?”** — the coordinator reads the live
  care state and summarizes what needs attention.
- **“Is ibuprofen safe with her medicines?”** — the medication agent
  checks CareLoop's own interaction table, then — after a consent card
  that shows exactly what will be sent — asks **RxGuard Commons**, an
  independent medication-safety network on another site, for a second
  opinion, and reports both.
- **“Request a refill for metformin.”** — the agent reads the current
  state, then a confirmation dialog shows the exact medicine, pharmacy
  and reference. Declining changes nothing; a version counter makes a
  stale confirmation harmless.
- **“She needs a blood test next week.”** — real diary slots are offered;
  “the first one, please” books it, the dashboard updates, and the agent
  offers to put a ride on the care plan.
- **“Build the shopping list.”** — built from the diet plan and what's
  running low, split by grocery vs pharmacy.
- **“Book her a flight.”** — a plain refusal: the network's grounding
  states what it cannot do, and it never invents a capability.

### How it uses the Open Agentic Web spec (MVP Profile 0.3)

CareLoop is a complete, self-contained implementation of the profile —
both a conforming **site** and a working **runtime**:

- **Published network as data.** `agent-manifest.json` + the `careloop`
  network (authored in HOCON, published as `careloop.network.json`,
  Neuro SAN data model): a front agent and three specialists with
  grounded instructions, capability limits and sample queries.
- **A browser runtime that executes it.** The runtime loads and validates
  the network (duplicate/missing agents and bad references are rejected
  before any model call), builds per-agent tool tables, and runs the
  agent loop with hard budgets: 24 invocations, 4 partner calls, depth 5,
  90 seconds per visitor message.
- **Site actions with real safety semantics.** Eight registered actions
  (`website_*` tools). The two irreversible ones (`request_refill`,
  `book_appointment`) require a confirmation dialog fed by a read-only
  check, and carry `expectedVersion` so a confirmed action can never run
  twice against changed state. Refusals return structured reasons, never
  fake success.
- **Interoperability, both directions.** CareLoop *calls* RxGuard Commons
  via the §3.2 peer protocol: manifest fetch, exact network-name match,
  validation, a consent card showing the first 140 characters of the
  request, the peer running locally on the caller's router and key, a
  closed peer policy (`allowed_peers` lists exactly one origin), and no
  private context crossing — only medicine names are sent. And CareLoop
  is *callable*: its action bridge (`nsdeploy-actions-v1`) shares one
  read-only action — public clinic/pharmacy facts — with any caller
  origin, while family records stay local-only.
- **BYOK, honestly.** With no key, a deterministic built-in planner runs
  the same network, so judges get the full flow with zero setup and zero
  network calls. A visitor can add their own OpenAI-compatible provider
  key (presets included); it stays in their browser's storage, is sent
  only to their provider, and is never transmitted to partner sites —
  peers always run on the caller's router.
- **Observable execution.** The page shows which router is in use, which
  agents ran, which actions were confirmed, and which origins were
  contacted.

### Why it matters

Elder care coordination is a universal, growing, emotionally real job
that today's software fragments across apps. CareLoop shows the agentic
web's actual promise for it: not a chatbot bolted onto a page, but a
published, inspectable network of specialists that acts carefully on the
page it lives on, double-checks safety-critical answers with an
independent site's agents, asks before doing anything irreversible, and
can itself be called by a clinic's or another family's agents. Every
piece of that is visible and verifiable in the demo — including the
refusals.

### What's real, what's demo

Margaret and her data are fictional and live only in the page; the
pharmacy and clinic are illustrative; medicine tables are small
educational subsets, clearly labeled “not medical advice.” The agent
network, runtime, action safety model, consent flow and cross-site
interoperability are fully real and run as described.

## Built with

- Vanilla JavaScript (ES modules) — no framework, no build step, no backend
- The Open Agentic Web MVP Profile 0.3: agent-manifest.json, Neuro SAN
  network model (HOCON + JSON), links.json, nsdeploy action bridge
- HTML/CSS (system fonts, zero external requests)
- Optional BYOK: any OpenAI-compatible chat-completions endpoint
- Partner: RxGuard Commons (independent site, linked via links.json)
- Node.js test harness (offline end-to-end tests of the demo flow)

## Links

- Live site: [PARENT — GitHub Pages URL]
- Code: [PARENT — repository URL, if made public]
- Partner site: https://ihnpop.github.io/rxguard-commons/
- Spec: https://github.com/cognizant-ai-labs/agentic-web
