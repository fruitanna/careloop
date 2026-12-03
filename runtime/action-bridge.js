// The action bridge server: the page other agent sites load in a hidden
// frame (or a popup, for writes) before they run this site's network.
//
// It speaks nsdeploy-actions-v1, the bridge protocol of the Open Agentic
// Web reference runtime:
// - this page announces {protocol, type: "ready"} to its parent or opener
//   until the caller answers {protocol, type: "connect"} with a
//   MessageChannel port;
// - over the port, {id, type: "catalog"} returns the definitions this
//   caller may use - only actions registered with availability other than
//   "local-only" whose callerOrigins list names the caller's origin, or
//   "*";
// - {id, type: "execute", name, args, requestId} validates the arguments,
//   runs the action on this origin and replies {id, ok, value}. A write the
//   visitor must confirm runs in this site's own window, never silently in
//   a hidden frame.
//
// The bridge reads agent-manifest.json in its own folder; that manifest
// names the module with the shared actions (bridge-actions.js). It loads
// none of the site's page code.

import { ActionRegistry } from "./actions.js";

const PROTOCOL = "nsdeploy-actions-v1";

async function serveActionBridge() {
  const base = new URL("./", location.href).href.replace(/\/$/, "");
  const response = await fetch(`${base}/agent-manifest.json`);
  if (!response.ok) throw new Error("Cannot load action manifest.");
  const manifest = await response.json();

  const registry = new ActionRegistry();
  const scope = { base, network: manifest.networks?.[0]?.name || "network", origin: location.origin };
  if (manifest.actions?.module) {
    const mod = await import(new URL(manifest.actions.module, `${base}/`).href);
    if (typeof mod.registerActions !== "function") throw new Error("Bridge action modules must export registerActions.");
    await mod.registerActions({ register: (def) => registry.register(scope, def) });
  }

  const peer = window.opener || (window.parent !== window ? window.parent : null);
  if (!peer) {
    document.body.textContent = "Open this page through an agent action.";
    return;
  }

  let connected = false;
  const ready = () => { if (!connected) peer.postMessage({ protocol: PROTOCOL, type: "ready" }, "*"); };
  const interval = setInterval(ready, 250);
  ready();
  window.addEventListener("pagehide", () => clearInterval(interval), { once: true });

  window.addEventListener("message", (event) => {
    if (connected || event.source !== peer || event.origin === "null") return;
    if (event.data?.protocol !== PROTOCOL || event.data?.type !== "connect" || event.ports.length !== 1) return;
    connected = true;
    clearInterval(interval);
    const caller = event.origin;
    const allowed = registry.catalog(scope).filter(
      (e) => e.availability !== "local-only" && (e.callerOrigins.includes(caller) || e.callerOrigins.includes("*")),
    );
    const port = event.ports[0];
    const seenRequests = new Set();
    let busy = false;

    port.onmessage = async ({ data }) => {
      const id = data?.id;
      if (!Number.isSafeInteger(id)) return;
      try {
        if (data.type === "catalog") {
          const value = allowed.map(({ name, description, inputSchema, outputSchema, effect, availability }) =>
            ({ name, description, inputSchema, outputSchema, effect, availability }));
          port.postMessage({ id, ok: true, value });
          return;
        }
        if (data.type !== "execute" || busy) throw new Error("Invalid or concurrent action request.");
        const entry = allowed.find((e) => e.name === data.name);
        if (!entry) throw new Error("Action is not exposed to this caller.");
        if (data.requestId && entry.effect !== "read") {
          if (seenRequests.has(data.requestId)) throw new Error("This request was already received; its outcome stands.");
          seenRequests.add(data.requestId);
        }
        busy = true;
        try {
          const plan = registry.prepare({ action: entry.ref, arguments: data.args || {} });
          if (plan.error) throw new Error(plan.error);
          const confirm = entry.effect === "irreversible" && !entry.confirmsInWindow
            ? (items) => reviewInWindow(items)
            : null;
          const receipt = await registry.execute(plan, confirm, data.requestId || `bridge-${id}`);
          if (receipt.status === "cancelled") throw new Error("The visitor declined the action.");
          if (receipt.status === "unknown") throw new Error(receipt.error || "The action's outcome is unknown.");
          port.postMessage({ id, ok: true, value: receipt.result });
        } finally {
          busy = false;
        }
      } catch (error) {
        port.postMessage({ id, ok: false, error: error.message || String(error) });
      }
    };
    port.start?.();
  });
}

// Writes are confirmed here, in this site's own window, with the action,
// its arguments and the caller's origin on display.
function reviewInWindow(items) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.style.cssText = "max-width:640px;width:85%;max-height:85vh;overflow:auto;border:1px solid #888;border-radius:12px;padding:24px;font:16px system-ui";
    const heading = document.createElement("h2");
    heading.textContent = "Review actions";
    heading.tabIndex = -1;
    const details = document.createElement("pre");
    details.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere";
    details.textContent = items.map((i) => `${i.action} - ${i.origin} (${i.effect})\n${i.description || ""}\n${JSON.stringify(i.arguments, null, 2)}`).join("\n\n");
    const yes = document.createElement("button");
    yes.textContent = "Confirm actions";
    const no = document.createElement("button");
    no.textContent = "Cancel";
    const finish = (value) => { dialog.close(); dialog.remove(); resolve(value); };
    yes.onclick = () => finish(true);
    no.onclick = () => finish(false);
    dialog.addEventListener("cancel", (e) => { e.preventDefault(); finish(false); });
    dialog.append(heading, details, yes, no);
    document.body.append(dialog);
    dialog.showModal();
    heading.focus();
  });
}

serveActionBridge().catch((error) => {
  document.body.textContent = `Action bridge error: ${error.message}`;
});
