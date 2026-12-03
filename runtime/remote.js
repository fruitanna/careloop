// Loading other agent sites, per section 3.2 of the MVP spec, plus the two
// transports a loaded network can use: the nsdeploy-actions-v1 bridge (the
// peer's own actions, served by its bridge page) and MCP over HTTP.
//
// A peer network is identified by a URL whose last path component is the
// network name; the manifest at <base>/agent-manifest.json must list that
// exact name. The peer's definition is fetched, validated by the engine,
// and run locally in this browser, on this site's router and key. The key
// is never sent to the peer.

import { parseHocon } from "./hocon.js";

export function splitNetworkUrl(networkUrl) {
  const url = new URL(networkUrl);
  const parts = url.pathname.split("/").filter(Boolean);
  if (!parts.length) throw new Error(`"${networkUrl}" does not name a network.`);
  const name = decodeURIComponent(parts[parts.length - 1]);
  const base = `${url.origin}/${parts.slice(0, -1).join("/")}${parts.length > 1 ? "/" : ""}`;
  return { base: base.replace(/\/$/, "") === url.origin ? `${url.origin}/` : base, name };
}

export function parseNetworkText(text) {
  const trimmed = String(text).trim();
  if (trimmed.startsWith("{")) {
    try { return JSON.parse(trimmed); } catch { /* fall through to HOCON */ }
  }
  return parseHocon(trimmed);
}

export class PeerLoader {
  constructor(fetchImpl) {
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.cache = new Map();
  }

  async fetchJson(url) {
    const response = await this.fetch(url);
    if (!response.ok) throw new Error(`Failed to fetch ${url} (HTTP ${response.status}).`);
    return response.json();
  }

  async fetchText(url) {
    const response = await this.fetch(url);
    if (!response.ok) throw new Error(`Failed to fetch ${url} (HTTP ${response.status}).`);
    return response.text();
  }

  // Resolve a peer network URL to {base, name, manifest, network}.
  async load(networkUrl) {
    if (this.cache.has(networkUrl)) return this.cache.get(networkUrl);
    const { base, name } = splitNetworkUrl(networkUrl);
    const manifest = await this.fetchJson(`${base}agent-manifest.json`);
    const entry = (manifest.networks || []).find((n) => n.name === name);
    if (!entry) throw new Error(`The site at ${base} publishes no network named "${name}".`);
    const definitionUrl = new URL(entry.hocon, `${base}`).href;
    const network = parseNetworkText(await this.fetchText(definitionUrl));
    let links = null;
    try { links = await this.fetchJson(`${base}links.json`); } catch { /* optional */ }
    const loaded = { base, name, manifest, entry, network, links };
    this.cache.set(networkUrl, loaded);
    return loaded;
  }
}

// --- the nsdeploy-actions-v1 bridge client ---
//
// The caller loads the peer's bridge page in a hidden frame. The bridge
// announces {protocol, type: "ready"} until the caller answers with
// {protocol, type: "connect"} and a MessageChannel port. Over the port go
// {id, type: "catalog"} and {id, type: "execute", name, args, requestId};
// replies are {id, ok, value} or {id, ok: false, error}.

export const BRIDGE_PROTOCOL = "nsdeploy-actions-v1";

export class ActionBridgeClient {
  constructor(url, hooks = {}) {
    this.url = url;
    this.hooks = hooks; // {createFrame(url), openWindow(url)}
    this.pending = new Map();
    this.seq = 0;
    this.port = null;
    this.frame = null;
    this.popup = null;
  }

  async connect(popup = false, signal) {
    if (this.port) return;
    if (typeof document === "undefined") throw new Error("Action bridge unavailable outside a browser.");
    const origin = new URL(this.url).origin;
    let peer;
    const ready = new Promise((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); window.removeEventListener("message", receive); };
      const receive = (event) => {
        if (event.source !== peer || event.origin !== origin) return;
        if (event.data?.protocol !== BRIDGE_PROTOCOL || event.data?.type !== "ready") return;
        const channel = new MessageChannel();
        this.port = channel.port1;
        this.port.onmessage = ({ data }) => {
          const pending = this.pending.get(data?.id);
          if (!pending) return;
          this.pending.delete(data.id);
          clearTimeout(pending.timer);
          if (data.ok) pending.resolve(data.value);
          else pending.reject(new Error(data.error || "The action failed."));
        };
        peer.postMessage({ protocol: BRIDGE_PROTOCOL, type: "connect" }, origin, [channel.port2]);
        cleanup();
        resolve();
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("Action bridge unavailable. Check the site's framing policy; no action was sent."));
      }, popup ? 120000 : 10000);
      window.addEventListener("message", receive);
    });
    ready.catch(() => {});
    try {
      if (popup) {
        if (!this.hooks.openWindow) throw new Error("Action bridge unavailable: no window opener.");
        peer = await this.hooks.openWindow(this.url, signal);
        this.popup = peer;
      } else if (this.hooks.createFrame) {
        const frame = this.hooks.createFrame(this.url);
        this.frame = frame;
        peer = frame.window;
      } else {
        const iframe = document.createElement("iframe");
        iframe.hidden = true;
        iframe.title = "Site action bridge";
        iframe.sandbox = "allow-scripts allow-same-origin";
        iframe.src = this.url;
        document.body.append(iframe);
        this.frame = { element: iframe, dispose: () => iframe.remove() };
        peer = iframe.contentWindow;
      }
      await ready;
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  request(type, payload = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Action response timed out; outcome unknown. Check the site before retrying."));
      }, type === "execute" ? 180000 : 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.port.postMessage({ ...payload, id, type });
    });
  }

  dispose() {
    try { this.port?.close(); } catch { /* already closed */ }
    this.port = null;
    this.frame?.dispose?.();
    this.frame?.element?.remove?.();
    this.frame = null;
    if (this.popup && !this.popup.closed) this.popup.close();
    this.popup = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Action bridge closed; outcome unknown."));
    }
    this.pending.clear();
  }
}

// --- a minimal MCP client (streamable HTTP, JSON-RPC) ---

export class McpClient {
  constructor(url, fetchImpl) {
    this.url = url;
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.sessionId = null;
    this.seq = 0;
    this.ready = null;
  }

  async rpc(method, params, isNotification = false) {
    const id = isNotification ? undefined : ++this.seq;
    const response = await this.fetch(this.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(this.sessionId ? { "Mcp-Session-Id": this.sessionId } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...(id !== undefined ? { id } : {}), method, ...(params ? { params } : {}) }),
    });
    this.sessionId = response.headers?.get?.("mcp-session-id") || this.sessionId;
    if (isNotification) return null;
    if (!response.ok) throw new Error(`MCP server answered HTTP ${response.status}.`);
    const type = response.headers?.get?.("content-type") || "";
    if (type.includes("text/event-stream")) {
      const text = await response.text();
      const messages = text.split("\n").filter((l) => l.startsWith("data:")).map((l) => {
        try { return JSON.parse(l.slice(5)); } catch { return null; }
      }).filter(Boolean);
      const reply = messages.find((m) => m.id === id);
      if (!reply) throw new Error("MCP server sent no reply.");
      if (reply.error) throw new Error(reply.error.message || "MCP error.");
      return reply.result;
    }
    const data = await response.json();
    if (data.error) throw new Error(data.error.message || "MCP error.");
    return data.result;
  }

  async connect() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.rpc("initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "careloop-runtime", version: "1.0.0" },
        });
        await this.rpc("notifications/initialized", null, true);
      })();
    }
    return this.ready;
  }

  async listTools() {
    await this.connect();
    const result = await this.rpc("tools/list", {});
    return result?.tools || [];
  }

  async callTool(name, args) {
    await this.connect();
    return this.rpc("tools/call", { name, arguments: args || {} });
  }
}
