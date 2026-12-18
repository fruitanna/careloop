// Boots the runtime in a page's assistant section and renders its UI:
// the chat, the "agents working for you" panel, the consent cards, the
// confirmation dialog default, and the AI model settings (BYOK) panel.
//
// The page provides the mount markup (templates call it #agent-app) with
// data-ns-slot="header" | "chat" | "agents" | "settings" children. site.js
// may replace engine.onActionConfirm with the site's own dialog wording;
// the defaults here are complete on their own.
//
// Everything the visitor sees about execution - which router is in use,
// which agents ran, which origins were contacted, which actions were
// confirmed - is shown without ever exposing a key (spec section 5,
// "Observable execution").

import { Engine } from "./engine.js";
import { PROVIDER_PRESETS, describeProfile } from "./byok.js";

export async function boot(selector, { originUrl } = {}) {
  const mount = document.querySelector(selector);
  if (!mount) throw new Error(`No element matches ${selector}.`);
  const ui = new ChatUI(mount);
  const engine = new Engine({
    baseUrl: originUrl || new URL("./", document.baseURI).href,
    hooks: {
      onActionConfirm: (items) => ui.reviewActions(items),
      onConsent: (info) => ui.consentCard(info),
      onActionWindowPrompt: ({ url, origin }) => ui.actionWindowPrompt(url, origin),
    },
  });
  ui.attach(engine);
  await engine.boot();
  ui.ready(engine);
  window.__nsweb = { engine };
  return { engine };
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// A small, safe Markdown subset for agent replies: escape everything, then
// bold, italic, inline code, links, headings and lists. Model text is
// never inserted as raw HTML.
export function renderMarkdown(text) {
  const inline = (s) => esc(s)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const out = [];
  let list = null;
  const flush = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const line of String(text || "").split("\n")) {
    const trimmed = line.trim();
    if (/^#{1,3}\s/.test(trimmed)) {
      flush();
      out.push(`<p class="cl-h">${inline(trimmed.replace(/^#{1,3}\s+/, ""))}</p>`);
    } else if (/^[-*]\s+/.test(trimmed)) {
      if (list !== "ul") { flush(); list = "ul"; out.push("<ul>"); }
      out.push(`<li>${inline(trimmed.replace(/^[-*]\s+/, ""))}</li>`);
    } else if (/^\d+\.\s+/.test(trimmed)) {
      if (list !== "ol") { flush(); list = "ol"; out.push("<ol>"); }
      out.push(`<li>${inline(trimmed.replace(/^\d+\.\s+/, ""))}</li>`);
    } else if (!trimmed) {
      flush();
    } else {
      flush();
      out.push(`<p>${inline(trimmed)}</p>`);
    }
  }
  flush();
  return out.join("\n");
}

class ChatUI {
  constructor(mount) {
    this.mount = mount;
    this.headerSlot = mount.querySelector('[data-ns-slot="header"]');
    this.chatSlot = mount.querySelector('[data-ns-slot="chat"]');
    this.agentsSlot = mount.querySelector('[data-ns-slot="agents"]');
    this.settingsSlot = mount.querySelector('[data-ns-slot="settings"]');
    this.streamBubble = null;
    this.busy = false;
  }

  attach(engine) {
    this.engine = engine;
    engine.on((event) => this.onEvent(event));
  }

  ready(engine) {
    const { manifest, top } = engine;
    if (this.headerSlot) {
      this.headerSlot.innerHTML = `
        <div class="cl-header">
          <strong>${esc(manifest.brand || "Assistant")}</strong>
          <span class="cl-mode" id="cl-mode-line">${esc(describeProfile(engine.profile))}</span>
        </div>`;
    }
    if (this.chatSlot) {
      this.chatSlot.innerHTML = `
        <div class="cl-msgs" id="cl-msgs" aria-live="polite"></div>
        <form class="cl-form" id="cl-form">
          <label class="cl-sr" for="cl-input">Message the assistant</label>
          <input data-agent-check="input" id="cl-input" type="text" autocomplete="off" placeholder="Ask about refills, appointments, medicines, shopping...">
          <button data-agent-check="send" type="submit" id="cl-send">Send</button>
        </form>`;
      this.msgs = this.chatSlot.querySelector("#cl-msgs");
      this.addBot(top.entry.description || "How can I help?");
      this.chatSlot.querySelector("#cl-form").addEventListener("submit", (event) => {
        event.preventDefault();
        const input = this.chatSlot.querySelector("#cl-input");
        const text = input.value.trim();
        if (!text || this.busy) return;
        input.value = "";
        void this.send(text);
      });
    }
    if (this.agentsSlot) {
      this.agentsSlot.innerHTML = `
        <details class="cl-agents">
          <summary>Agents working for you</summary>
          <ul class="cl-activity" id="cl-activity"></ul>
          <p class="cl-origins" id="cl-origins"></p>
        </details>`;
      this.activity = this.agentsSlot.querySelector("#cl-activity");
      this.originsLine = this.agentsSlot.querySelector("#cl-origins");
      this.origins = new Set();
    }
    if (this.settingsSlot) this.renderSettings();
  }

  async send(text) {
    this.busy = true;
    this.setFormEnabled(false);
    try {
      await this.engine.runTurn(text);
    } catch (error) {
      this.addError(error.message || String(error));
    } finally {
      this.busy = false;
      this.setFormEnabled(true);
      this.chatSlot?.querySelector("#cl-input")?.focus();
    }
  }

  setFormEnabled(enabled) {
    const input = this.chatSlot?.querySelector("#cl-input");
    const button = this.chatSlot?.querySelector("#cl-send");
    if (input) input.disabled = !enabled;
    if (button) button.disabled = !enabled;
  }

  onEvent(event) {
    switch (event.type) {
      case "user":
        this.addUser(event.text);
        break;
      case "delta":
        if (event.agent === this.engine.top.frontMan) this.stream(event.text);
        break;
      case "assistant":
        this.finishStream(event.text);
        break;
      case "error":
        this.addError(event.message);
        break;
      case "agent-start":
        this.logActivity(`${event.agent} is working...`);
        break;
      case "tool-start":
        if (event.kind === "action") this.logActivity(`Calling ${event.tool}...`);
        break;
      case "receipt":
        this.logActivity(`${event.tool}: ${event.status}`);
        break;
      case "peer":
        this.origins?.add(`${event.label} (${event.origin})`);
        if (this.originsLine) this.originsLine.textContent = `Contacted: ${[...this.origins].join("; ")}`;
        this.logActivity(`Contacting ${event.label}...`);
        break;
      default:
        break;
    }
  }

  addUser(text) {
    this.streamBubble = null;
    const div = document.createElement("div");
    div.className = "cl-msg user";
    div.textContent = text;
    this.msgs?.append(div);
    this.scroll();
  }

  addBot(text) {
    const div = document.createElement("div");
    div.className = "cl-msg bot";
    div.innerHTML = renderMarkdown(text);
    this.msgs?.append(div);
    this.scroll();
    return div;
  }

  stream(token) {
    if (!this.streamBubble) {
      this.streamBubble = this.addBot("");
      this.streamText = "";
    }
    this.streamText += token;
    this.streamBubble.textContent = this.streamText;
    this.scroll();
  }

  finishStream(text) {
    if (this.streamBubble) {
      this.streamBubble.innerHTML = renderMarkdown(text);
      this.streamBubble = null;
      this.streamText = "";
    } else {
      this.addBot(text);
    }
    this.scroll();
  }

  addError(message) {
    const div = document.createElement("div");
    div.className = "cl-msg error";
    div.textContent = message;
    this.msgs?.append(div);
    this.scroll();
  }

  logActivity(line) {
    if (!this.activity) return;
    const li = document.createElement("li");
    li.textContent = line;
    this.activity.append(li);
    while (this.activity.children.length > 40) this.activity.firstChild.remove();
  }

  scroll() {
    if (this.msgs) this.msgs.scrollTop = this.msgs.scrollHeight;
  }

  // The consent card: names the destination and shows the first 140
  // characters of the request before anything is sent (spec 3.2 and 5).
  consentCard(info) {
    return new Promise((resolve) => {
      const card = document.createElement("div");
      card.className = "cl-consent";
      const host = (() => { try { return new URL(info.peerOrigin).host; } catch { return info.peerOrigin; } })();
      card.innerHTML = `
        <p class="cl-consent-title">Contact ${esc(info.peerLabel || host)}?</p>
        <p>The assistant wants to contact <strong>${esc(host)}</strong>${info.kind === "mcp" ? " (an MCP server)" : ""}. It will receive only this request:</p>
        <blockquote>${esc(String(info.requestText || "").slice(0, 140))}</blockquote>
        <p class="cl-consent-note">The site runs in your browser on your own model settings. Your key is never sent to it.</p>
        <div class="cl-consent-buttons">
          <button type="button" data-answer="allow">Allow once</button>
          <button type="button" data-answer="always">Always allow ${esc(host)}</button>
          <button type="button" data-answer="decline">Decline</button>
        </div>`;
      card.addEventListener("click", (event) => {
        const button = event.target.closest("[data-answer]");
        if (!button) return;
        card.querySelectorAll("button").forEach((b) => { b.disabled = true; });
        card.classList.add("answered");
        resolve(button.dataset.answer);
      });
      this.msgs?.append(card);
      this.scroll();
    });
  }

  // Before a partner's write opens its own window, the chat asks in a
  // message with an Open button: window.open must happen in the click.
  actionWindowPrompt(url, origin) {
    return new Promise((resolve, reject) => {
      const div = document.createElement("div");
      div.className = "cl-msg bot";
      div.innerHTML = `<p>Continue at <strong>${esc(origin)}</strong> to authorize this action. It opens in that site's own window, where you confirm it there.</p>`;
      const open = document.createElement("button");
      open.type = "button";
      open.textContent = `Open ${(() => { try { return new URL(origin).host; } catch { return origin; } })()}`;
      open.addEventListener("click", () => {
        const popup = window.open(url, "_blank", "popup,width=700,height=650");
        if (!popup) {
          this.addError("Allow popups for this page, then ask again.");
          reject(new Error("Popup blocked."));
          return;
        }
        open.disabled = true;
        resolve(popup);
      });
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      cancel.addEventListener("click", () => { div.remove(); reject(new Error("Action window cancelled; action not started.")); });
      div.append(open, cancel);
      this.msgs?.append(div);
      this.scroll();
    });
  }

  // The default confirmation dialog for irreversible actions. site.js may
  // replace engine.onActionConfirm with the site's own wording.
  reviewActions(items) {
    return new Promise((resolve) => {
      const dialog = document.createElement("dialog");
      dialog.className = "cl-review";
      const heading = document.createElement("h2");
      heading.textContent = "Confirm this action?";
      heading.tabIndex = -1;
      const details = document.createElement("pre");
      details.textContent = items.map((i) => `${i.action} - ${i.origin} (${i.effect})\n${i.description || ""}\n${JSON.stringify(i.arguments, null, 2)}`).join("\n\n");
      const yes = document.createElement("button");
      yes.textContent = "Confirm";
      const no = document.createElement("button");
      no.textContent = "Cancel";
      const finish = (value) => { dialog.close(); dialog.remove(); resolve(value); };
      yes.addEventListener("click", () => finish(true));
      no.addEventListener("click", () => finish(false));
      dialog.addEventListener("cancel", (e) => { e.preventDefault(); finish(false); });
      dialog.append(heading, details, yes, no);
      document.body.append(dialog);
      dialog.showModal();
      heading.focus();
    });
  }

  // --- AI model settings (BYOK) ---

  renderSettings() {
    const engine = this.engine;
    const profile = engine.profile;
    this.settingsSlot.innerHTML = `
      <details class="cl-settings">
        <summary>⚙ AI model settings</summary>
        <p class="cl-inuse">In use: <strong>${esc(describeProfile(profile))}</strong></p>
        <p>CareLoop's agents run entirely in your browser. With no key, a built-in
        demo planner runs them locally and nothing leaves this page. Add your own
        AI provider key to run them on a real model instead. Your key stays in this
        browser's storage for this site, is sent only to the provider you pick, and
        is never sent to any other site - including sites the assistant contacts.</p>
        <form id="cl-byok-form">
          <label>Provider
            <select id="cl-byok-preset">
              ${PROVIDER_PRESETS.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}
            </select>
          </label>
          <label>Provider URL
            <input id="cl-byok-url" type="url" placeholder="https://api.otari.ai/api/v1">
          </label>
          <label>Model
            <input id="cl-byok-model" type="text" placeholder="alibaba/qwen3.8-flash">
          </label>
          <label>API key
            <input id="cl-byok-key" type="password" autocomplete="off" placeholder="Paste your key">
          </label>
          <p class="cl-keyhint" id="cl-byok-hint"></p>
          <div class="cl-settings-buttons">
            <button type="submit">Save and start</button>
            ${profile ? `<button type="button" id="cl-byok-delete">Delete setup</button>` : ""}
          </div>
        </form>
      </details>`;
    const form = this.settingsSlot.querySelector("#cl-byok-form");
    const presetSel = form.querySelector("#cl-byok-preset");
    const urlInput = form.querySelector("#cl-byok-url");
    const modelInput = form.querySelector("#cl-byok-model");
    const keyInput = form.querySelector("#cl-byok-key");
    const hint = form.querySelector("#cl-byok-hint");
    const applyPreset = () => {
      const preset = PROVIDER_PRESETS.find((p) => p.id === presetSel.value);
      if (preset.baseUrl) urlInput.value = preset.baseUrl;
      if (preset.model) modelInput.value = preset.model;
      hint.textContent = preset.keyHint;
    };
    presetSel.addEventListener("change", applyPreset);
    if (profile) {
      urlInput.value = profile.baseUrl || "";
      modelInput.value = profile.model || "";
      keyInput.placeholder = "Saved - paste a new key to replace it";
    }
    applyPreset();
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const preset = PROVIDER_PRESETS.find((p) => p.id === presetSel.value);
      const saved = engine.profiles.save({
        id: `profile-${Date.now()}`,
        name: preset.name,
        baseUrl: urlInput.value.trim(),
        model: modelInput.value.trim(),
        key: keyInput.value.trim() || profile?.key || "",
      });
      const line = this.mount.querySelector("#cl-mode-line");
      if (line) line.textContent = describeProfile(saved);
      this.renderSettings();
      this.addBot(`Settings saved. The assistant now runs on ${saved.model} at ${saved.baseUrl}. Your key stays in this browser and goes only to that provider.`);
    });
    form.querySelector("#cl-byok-delete")?.addEventListener("click", () => {
      engine.profiles.remove(profile.id);
      const line = this.mount.querySelector("#cl-mode-line");
      if (line) line.textContent = describeProfile(null);
      this.renderSettings();
      this.addBot("Setup deleted. The assistant is back to the built-in demo planner - no key, nothing leaves your browser.");
    });
  }
}
