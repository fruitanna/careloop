// The browser runtime engine for the Open Agentic Web (MVP Profile 0.3).
//
// It loads a site's agent-manifest.json, resolves and validates the
// published network definition, runs the front agent and its internal
// agents in the page, translates callable capabilities into model-visible
// tools, dispatches approved calls, and returns structured results.
//
// Tenets it implements:
// - Portable networks are data (Neuro SAN model, JSON or HOCON subset),
//   validated before any model call: duplicate or missing agent
//   references, an invalid front agent and unsupported definitions are
//   rejected with visible errors (spec 3.1).
// - Inference is pluggable: the visitor's own router and key when they
//   provide one (BYOK, spec 4), otherwise this runtime's built-in local
//   planner, a deterministic model that needs no key and sends nothing
//   anywhere. A loaded peer always runs on the caller's router.
// - Peers load by the section 3.2 protocol: exact network name from the
//   peer's manifest, consent before any third-party contact, the peer's
//   agents run locally, private context (sly_data) is deny-by-default and
//   never crosses to a peer.
// - Execution is bounded: finite depth, agent invocations, remote calls
//   and elapsed time per visitor message; failures fail closed and are
//   reported, never dressed up as success.

import { ActionRegistry } from "./actions.js";
import { LlmClient, LlmError } from "./llm.js";
import { LocalModel } from "./local-model.js";
import { PeerLoader, ActionBridgeClient, McpClient, splitNetworkUrl } from "./remote.js";
import { parseHocon, expandInstructions } from "./hocon.js";
import { ProfileStore } from "./byok.js";

// An agent's declared parameters need not be called "request". Pass every
// argument on, so a peer agent that takes e.g. {medications: [...]} is not
// handed an empty request.
export function requestTextFor(args) {
  if (typeof args?.request === "string") return args.request;
  return Object.entries(args || {})
    .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(", ") : typeof value === "object" ? JSON.stringify(value) : value}`)
    .join(". ");
}

export function toolNameForUrl(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const last = parts[parts.length - 1] || "partner";
  return last.replace(/[^A-Za-z0-9_-]/g, "_");
}

// Validate a network definition and index its agents. Throws on anything
// the spec says to reject before execution.
export function compileNetwork(network, label = "network") {
  if (!network || typeof network !== "object") throw new Error(`${label}: the network definition is not an object.`);
  const tools = network.tools;
  if (!Array.isArray(tools) || !tools.length) throw new Error(`${label}: the network publishes no agents.`);
  const agents = new Map();
  for (const tool of tools) {
    if (!tool?.name) throw new Error(`${label}: an agent has no name.`);
    if (agents.has(tool.name)) throw new Error(`${label}: duplicate agent name "${tool.name}".`);
    if (!tool.function?.description) throw new Error(`${label}: agent "${tool.name}" has no function description.`);
    agents.set(tool.name, tool);
  }
  for (const tool of tools) {
    for (const ref of tool.tools || []) {
      if (typeof ref === "string") {
        if (ref.startsWith("http://") || ref.startsWith("https://")) continue;
        if (ref.startsWith("website_")) continue;
        if (!agents.has(ref)) throw new Error(`${label}: agent "${tool.name}" lists unknown agent "${ref}".`);
      } else if (ref && typeof ref === "object" && !ref.url) {
        throw new Error(`${label}: agent "${tool.name}" has an unsupported tool definition.`);
      }
    }
  }
  return {
    raw: network,
    agents,
    metadata: network.metadata || {},
    llmConfig: network.llm_config || {},
    maxSteps: network.max_steps || 12,
    limits: {
      maxDepth: network.execution_limits?.max_depth || 5,
      maxInvocations: network.execution_limits?.max_invocations || 24,
      maxRemoteCalls: network.execution_limits?.max_remote_calls || 4,
      timeoutMs: network.execution_limits?.timeout_ms || 90000,
    },
    replacements: network.commondefs?.replacement_strings || {},
    linkLabels: network.link_labels || {},
  };
}

export class Engine {
  constructor({ baseUrl, fetchImpl, importModule, storage, hooks = {} }) {
    this.baseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    this.origin = new URL(this.baseUrl).origin;
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.importModule = importModule || ((url) => import(url));
    this.hooks = hooks;
    this.profiles = new ProfileStore(storage);
    this.llm = new LlmClient(this.fetch);
    this.localModel = new LocalModel();
    this.peers = new PeerLoader(this.fetch);
    this.actions = new ActionRegistry();
    this.listeners = new Set();
    this.alwaysAllowed = new Set(); // origins, session-scoped consent memory
    this.slyData = {};
    this.frontMessages = [];
    this.mcpClients = new Map();
    // Confirmation and consent fail closed until the page provides them.
    this.onActionConfirm = hooks.onActionConfirm || (async () => false);
    this.onConsent = hooks.onConsent || (async () => "decline");
    this.onActionWindowPrompt = hooks.onActionWindowPrompt || null;
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event) {
    for (const listener of this.listeners) {
      try { listener(event); } catch { /* a listener must not break a run */ }
    }
    this.hooks.onTrace?.(event);
  }

  get profile() {
    return this.profiles.active();
  }

  get mode() {
    return this.profile ? "byok" : "local";
  }

  // --- loading ---

  async boot() {
    const manifest = await this.peers.fetchJson(`${this.baseUrl}agent-manifest.json`);
    this.manifest = manifest;
    const entry = (manifest.networks || [])[0];
    if (!entry) throw new Error("agent-manifest.json lists no networks.");
    let links = null;
    try { links = await this.peers.fetchJson(`${this.baseUrl}links.json`); } catch { /* optional */ }
    this.links = links;
    const definitionUrl = new URL(entry.hocon, this.baseUrl).href;
    const text = await this.peers.fetchText(definitionUrl);
    let networkJson;
    try { networkJson = JSON.parse(text); } catch { networkJson = parseHocon(text); }
    const compiled = compileNetwork(networkJson, entry.name);
    if (!compiled.agents.has(entry.front_man)) {
      throw new Error(`The manifest's front agent "${entry.front_man}" is not in the network.`);
    }
    this.top = {
      base: this.baseUrl,
      name: entry.name,
      frontMan: entry.front_man,
      manifest,
      entry,
      network: compiled,
      isLocal: true,
      origin: this.origin,
    };
    // Local site actions.
    if (manifest.actions?.module) {
      const scope = { base: this.baseUrl, network: entry.name, origin: this.origin };
      const moduleUrl = new URL(manifest.actions.module, this.baseUrl).href;
      const mod = await this.importModule(moduleUrl);
      if (typeof mod.registerActions !== "function") throw new Error("The actions module must export registerActions.");
      await mod.registerActions({ register: (def) => this.actions.register(scope, def) });
    }
    this.emit({ type: "ready", network: entry.name, frontMan: entry.front_man, mode: this.mode });
    return this.top;
  }

  // Load (and, in a browser, bridge) a peer network by its URL.
  async loadPeer(networkUrl) {
    const loaded = await this.peers.load(networkUrl);
    const compiled = compileNetwork(loaded.network, loaded.name);
    if (!compiled.agents.has(loaded.entry.front_man)) {
      throw new Error(`The peer's front agent "${loaded.entry.front_man}" is not in its network.`);
    }
    const ctx = {
      base: loaded.base,
      name: loaded.name,
      frontMan: loaded.entry.front_man,
      manifest: loaded.manifest,
      entry: loaded.entry,
      network: compiled,
      isLocal: false,
      origin: new URL(loaded.base).origin,
      url: networkUrl,
    };
    if (!ctx.bridgeLoaded) {
      ctx.bridgeLoaded = true;
      await this.registerRemoteActions(ctx);
    }
    return ctx;
  }

  // Discover the actions a peer shares through its bridge page and register
  // them under the peer's scope. Reads and writes both arrive this way; the
  // bridge enforces its own callerOrigins and confirmation rules.
  async registerRemoteActions(ctx) {
    const actionsMeta = ctx.manifest.actions;
    if (!actionsMeta?.bridge) return;
    if (typeof document === "undefined") {
      this.actions.discoveryIssues.push({ ...ctx, page: "Remote action bridge", reason: "Bridges need a browser; the peer runs without its shared actions here." });
      return;
    }
    const bridgeUrl = new URL(actionsMeta.bridge, `${ctx.base}`).href;
    const client = new ActionBridgeClient(bridgeUrl, { openWindow: this.onActionWindowPrompt });
    try {
      await client.connect(false);
      const catalog = await client.request("catalog");
      if (!Array.isArray(catalog) || catalog.length > 100) throw new Error("Invalid remote action catalog.");
      const scope = { base: ctx.base, network: ctx.name, origin: ctx.origin };
      for (const definition of catalog) {
        if (!(actionsMeta.agentTools || []).includes(definition.name)) continue;
        this.actions.register(scope, definition, async (args, { requestId, signal } = {}) => {
          const executor = new ActionBridgeClient(bridgeUrl, { openWindow: this.onActionWindowPrompt });
          try {
            await executor.connect(definition.effect !== "read" || definition.availability === "top-level", signal);
            return await executor.request("execute", { name: definition.name, args, requestId });
          } finally {
            executor.dispose();
          }
        });
      }
      if (!catalog.length) {
        this.actions.discoveryIssues.push({ ...ctx, page: "Remote action bridge", reason: "No actions exposed to this caller." });
      }
    } catch (error) {
      this.actions.discoveryIssues.push({ ...ctx, page: "Remote action bridge", reason: error.message });
    } finally {
      client.dispose();
    }
  }

  // --- inference ---

  // The active model for an invocation: the visitor's profile when they
  // have one (their model wins), else the built-in local planner. A peer
  // inherits the caller's router, never its own manifest's.
  modelFor(ctx, agentDef) {
    const profile = this.profile;
    if (!profile) return { kind: "local" };
    return {
      kind: "llm",
      baseUrl: profile.baseUrl,
      apiKey: profile.key || "",
      model: profile.model || ctx.network.llmConfig.model_name || this.top.network.llmConfig.model_name || "",
    };
  }

  async callModel(ctx, agentDef, messages, tools) {
    const choice = this.modelFor(ctx, agentDef);
    if (choice.kind === "local") {
      return this.localModel.complete({
        agent: { name: agentDef.name, description: agentDef.function?.description || "", networkName: ctx.name },
        messages,
        tools,
      });
    }
    const system = messages.find((m) => m.role === "system")?.content || "";
    const rest = messages.filter((m) => m.role !== "system");
    const result = await this.llm.complete({
      baseUrl: choice.baseUrl,
      apiKey: choice.apiKey,
      model: choice.model,
      messages: [{ role: "system", content: system }, ...rest],
      tools: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })),
      onToken: (token) => this.emit({ type: "delta", agent: agentDef.name, text: token }),
    });
    return result;
  }

  // --- tool tables ---

  buildToolTable(ctx, agentDef) {
    const tools = [];
    const seen = new Set();
    const push = (tool) => {
      if (seen.has(tool.name)) return;
      seen.add(tool.name);
      tools.push(tool);
    };
    const scope = { base: ctx.base, network: ctx.name };
    for (const ref of agentDef.tools || []) {
      if (typeof ref === "string" && ctx.network.agents.has(ref)) {
        const target = ctx.network.agents.get(ref);
        push({
          kind: "agent", name: ref,
          description: target.function.description,
          parameters: target.function.parameters || { type: "object", properties: { request: { type: "string" } }, required: ["request"] },
        });
      } else if (typeof ref === "string" && ref.startsWith("website_")) {
        const entry = this.actions.get({ scope, name: ref.slice("website_".length) });
        if (entry) {
          push({ kind: "action", name: ref, description: entry.description, parameters: entry.inputSchema, actionRef: entry.ref });
        }
      } else if (typeof ref === "string" && /^https?:\/\//.test(ref)) {
        const label = ctx.network.linkLabels[ref] || toolNameForUrl(ref);
        push({
          kind: "partner", name: toolNameForUrl(ref), partnerUrl: ref,
          description: `Hand off to the ${label} network. Give one short request in plain language; the visitor agrees on a card before anything is sent.`,
          parameters: { type: "object", properties: { request: { type: "string", description: "The request in plain language." } }, required: ["request"] },
        });
      } else if (ref && typeof ref === "object" && ref.url) {
        for (const toolName of ref.tools || []) {
          push({
            kind: "mcp", name: toolName, serverUrl: ref.url,
            description: `Tool ${toolName} on the MCP server at ${ref.url}. The visitor agrees before the server is contacted.`,
            parameters: { type: "object", properties: {} },
          });
        }
      }
    }
    // A site's own agents also get every local action the site registered,
    // as the reference runtime offers them; instructions scope their use.
    if (ctx.isLocal) {
      for (const entry of this.actions.catalog(scope)) {
        if (entry.availability !== "local-only") continue;
        push({ kind: "action", name: `website_${entry.name}`, description: entry.description, parameters: entry.inputSchema, actionRef: entry.ref });
      }
    }
    return tools;
  }

  // --- the agent loop ---

  async runTurn(text) {
    if (!this.top) throw new Error("The engine has not booted.");
    const budget = {
      startedAt: Date.now(),
      invocations: 0,
      remoteCalls: 0,
      limits: this.top.network.limits,
    };
    this.frontMessages.push({ role: "user", content: text });
    this.emit({ type: "user", text });
    try {
      const answer = await this.invokeAgent(this.top, this.top.frontMan, null, budget, 0, this.frontMessages);
      this.frontMessages.push({ role: "assistant", content: answer });
      this.emit({ type: "assistant", agent: this.top.frontMan, text: answer });
      return answer;
    } catch (error) {
      const message = error instanceof LlmError || error instanceof Error ? error.message : String(error);
      this.emit({ type: "error", message });
      throw error;
    }
  }

  // Run one agent. For the front agent, `history` is the kept conversation;
  // internal agents get a fresh conversation seeded with the request.
  async invokeAgent(ctx, agentName, requestText, budget, depth, history) {
    const agentDef = ctx.network.agents.get(agentName);
    if (!agentDef) throw new Error(`Unknown agent "${agentName}" in ${ctx.name}.`);
    if (depth > budget.limits.maxDepth) throw new Error(`Skipped ${agentName}: the call chain is deeper than ${budget.limits.maxDepth}.`);
    if (++budget.invocations > budget.limits.maxInvocations) throw new Error(`Stopped: more than ${budget.limits.maxInvocations} agent invocations for one message.`);
    if (Date.now() - budget.startedAt > budget.limits.timeoutMs) throw new Error("Stopped: the request ran past its time budget.");
    this.emit({ type: "agent-start", agent: agentName, network: ctx.name, depth });

    const tools = this.buildToolTable(ctx, agentDef);
    const system = expandInstructions(agentDef.instructions || "", ctx.network.replacements);
    const messages = history
      ? [{ role: "system", content: system }, ...history.filter((m) => m.role !== "system")]
      : [{ role: "system", content: system }, { role: "user", content: requestText || "" }];

    let answer = "";
    try {
      for (let step = 0; step < ctx.network.maxSteps; step++) {
        const outcome = await this.callModel(ctx, agentDef, messages, tools);
        if (!outcome.toolCalls?.length) {
          answer = outcome.text || "";
          break;
        }
        messages.push({
          role: "assistant",
          content: outcome.text || "",
          tool_calls: outcome.toolCalls.map((call) => ({
            id: call.id, type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.args || {}) },
          })),
        });
        for (const call of outcome.toolCalls) {
          const result = await this.dispatch(ctx, agentDef, call, tools, budget, depth);
          messages.push({ role: "tool", tool_call_id: call.id, content: result });
        }
      }
      if (!answer) answer = "I used up my steps before I could finish. Please try asking in a smaller step.";
    } finally {
      this.emit({ type: "agent-end", agent: agentName, network: ctx.name, depth });
    }
    return answer;
  }

  // Dispatch one tool call. Always returns the tool-result text for the
  // model; failures come back as honest error text, never as success.
  async dispatch(ctx, agentDef, call, tools, budget, depth) {
    const tool = tools.find((t) => t.name === call.name);
    this.emit({ type: "tool-start", agent: agentDef.name, tool: call.name, kind: tool?.kind || "unknown" });
    let result;
    try {
      if (!tool) {
        result = `Error from tool '${call.name}': that tool is not available to this agent.`;
      } else if (tool.kind === "agent") {
        const request = requestTextFor(call.args);
        const text = await this.invokeAgent(ctx, tool.name, request, budget, depth + 1, null);
        result = text;
      } else if (tool.kind === "action") {
        const plan = this.actions.prepare({ action: tool.actionRef, arguments: call.args || {} });
        if (plan.error) {
          result = `Error from tool '${call.name}': ${plan.error}`;
        } else {
          const receipt = await this.actions.execute(plan, this.onActionConfirm, call.id);
          this.emit({ type: "receipt", agent: agentDef.name, tool: call.name, status: receipt.status });
          result = JSON.stringify(receipt);
        }
      } else if (tool.kind === "partner") {
        result = await this.callPartner(ctx, tool, call, budget, depth);
      } else if (tool.kind === "mcp") {
        result = await this.callMcp(tool, call);
      } else {
        result = `Error from tool '${call.name}': unsupported tool kind.`;
      }
    } catch (error) {
      result = `Error from tool '${call.name}': ${error.message || String(error)}`;
    }
    this.emit({ type: "tool-end", agent: agentDef.name, tool: call.name });
    return result;
  }

  // --- partner networks (spec 3.2) ---

  async consentFor({ kind, origin, label, requestText }) {
    if (origin === this.origin) return "allow";
    if (this.alwaysAllowed.has(origin)) return "allow";
    const answer = await this.onConsent({ kind, peerOrigin: origin, peerLabel: label, requestText });
    if (answer === "always") this.alwaysAllowed.add(origin);
    return answer;
  }

  async callPartner(ctx, tool, call, budget, depth) {
    const url = tool.partnerUrl;
    const origin = new URL(url).origin;
    const label = ctx.network.linkLabels[url] || toolNameForUrl(url);
    const request = requestTextFor(call.args);
    // Peer policy of the calling site: a closed policy refuses any origin
    // its manifest does not list, before any contact or consent card.
    const policy = ctx.manifest.peer_policy;
    const allowed = ctx.manifest.allowed_peers || [];
    if (policy?.mode === "closed" && origin !== this.origin && !allowed.includes(origin)) {
      return `Error from tool '${call.name}': ${origin} is not in this site's allowed_peers, so the call was refused before any contact.`;
    }
    if (++budget.remoteCalls > budget.limits.maxRemoteCalls) {
      return `Skipped ${label}: the limit of ${budget.limits.maxRemoteCalls} partner calls for one message was reached.`;
    }
    const consent = await this.consentFor({ kind: "network", origin, label, requestText: request });
    if (consent === "decline") return `The user declined to contact ${new URL(url).host}.`;
    this.emit({ type: "peer", origin, label, url });
    const peerCtx = await this.loadPeer(url);
    // The peer runs locally, on the caller's router, with only the request
    // text: no chat history and no private context crosses.
    return this.invokeAgent(peerCtx, peerCtx.frontMan, request, budget, depth + 1, null);
  }

  // --- MCP tools (spec 3.1: consent before discovery or calls) ---

  async callMcp(tool, call) {
    const origin = new URL(tool.serverUrl).origin;
    const consent = await this.consentFor({ kind: "mcp", origin, label: origin, requestText: `Call MCP tool ${tool.name}` });
    if (consent === "decline") return `The user declined to contact ${origin}.`;
    if (!this.mcpClients.has(tool.serverUrl)) this.mcpClients.set(tool.serverUrl, new McpClient(tool.serverUrl, this.fetch));
    const client = this.mcpClients.get(tool.serverUrl);
    const result = await client.callTool(tool.name, call.args || {});
    const text = (result?.content || []).map((part) => part.text || "").filter(Boolean).join("\n");
    return text || JSON.stringify(result ?? {});
  }

  setSlyData(data) {
    // Private context is held by the runtime and, in this profile, never
    // forwarded: no allow rule in a published network here names a field
    // for a peer, and deny-by-default is the spec's rule.
    this.slyData = { ...(data || {}) };
  }
}
