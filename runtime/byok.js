// Bring-your-own-key profiles, per section 4 of the MVP spec.
//
// A profile is a router base URL, a model name and the visitor's credential.
// Profiles live in origin-scoped localStorage, are sent only to the router
// the visitor picked, and can be deleted at any time. Nothing here ever
// puts a key in a URL, a manifest, a prompt or a trace.

export const PROVIDER_PRESETS = [
  { id: "otari", name: "Mozilla Otari (hosted)", baseUrl: "https://api.otari.ai/api/v1", model: "alibaba/qwen3.8-flash", keyHint: "An otari.ai API key (starts with otk_)." },
  { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini", keyHint: "An OpenRouter API key (starts with sk-or-)." },
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", keyHint: "An OpenAI API key." },
  { id: "google", name: "Google AI Studio (OpenAI-compatible)", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/", model: "gemini-2.5-flash", keyHint: "A Google AI Studio API key." },
  { id: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", keyHint: "A Groq API key." },
  { id: "custom", name: "Another OpenAI-compatible provider", baseUrl: "", model: "", keyHint: "The provider must allow requests from the browser (CORS)." },
];

const STORAGE_KEY = "careloop.byok.profiles.v1";
const ACTIVE_KEY = "careloop.byok.active.v1";

export class ProfileStore {
  constructor(storage) {
    this.storage = storage || (typeof localStorage !== "undefined" ? localStorage : null);
  }

  list() {
    if (!this.storage) return [];
    try {
      const parsed = JSON.parse(this.storage.getItem(STORAGE_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  save(profile) {
    const profiles = this.list().filter((p) => p.id !== profile.id);
    profiles.push(profile);
    this.storage?.setItem(STORAGE_KEY, JSON.stringify(profiles));
    this.setActiveId(profile.id);
    return profile;
  }

  remove(id) {
    const profiles = this.list().filter((p) => p.id !== id);
    this.storage?.setItem(STORAGE_KEY, JSON.stringify(profiles));
    if (this.activeId() === id) this.storage?.removeItem(ACTIVE_KEY);
  }

  activeId() {
    return this.storage?.getItem(ACTIVE_KEY) || null;
  }

  setActiveId(id) {
    if (id) this.storage?.setItem(ACTIVE_KEY, id);
    else this.storage?.removeItem(ACTIVE_KEY);
  }

  active() {
    const id = this.activeId();
    return this.list().find((p) => p.id === id) || null;
  }
}

// The "in use" line never shows more of the key than its last four
// characters, the way the reference settings panel does.
export function describeProfile(profile) {
  if (!profile) return "Built-in demo planner (no key, nothing leaves your browser)";
  const tail = profile.key ? ` key ...${String(profile.key).slice(-4)}` : "";
  return `${profile.name || profile.baseUrl} - ${profile.model}${tail}`;
}
