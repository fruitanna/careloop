// The inference client: one OpenAI-compatible chat-completions call, with
// streaming, against the router the site's manifest names by default or
// the visitor picked in the settings panel (MVP spec, section 4).
//
// The visitor's key is attached only to requests to that router. It never
// appears in a URL, a prompt, a tool argument or a trace.

export class LlmError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export class LlmClient {
  constructor(fetchImpl) {
    this.fetch = fetchImpl || ((...a) => fetch(...a));
  }

  // messages: OpenAI-style [{role, content, tool_calls?, tool_call_id?}]
  // tools: [{name, description, parameters}]
  // Returns {text, toolCalls: [{id, name, args}]} with args parsed.
  async complete({ baseUrl, apiKey, model, messages, tools, onToken, signal }) {
    if (!baseUrl) throw new LlmError("No LLM router is configured. Add your provider in AI model settings, or use the built-in demo planner.");
    if (!model) throw new LlmError("No model is selected. Pick a model in AI model settings.");
    const url = `${String(baseUrl).replace(/\/$/, "")}/chat/completions`;
    const body = {
      model,
      messages,
      stream: true,
      ...(tools && tools.length
        ? { tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) }
        : {}),
    };
    let response;
    try {
      response = await this.fetch(url, {
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json",
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify(body),
      });
    } catch (error) {
      throw new LlmError(`Could not reach the LLM router at ${new URL(url).origin}: ${error.message}`);
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new LlmError(`The LLM router answered HTTP ${response.status}${text ? `: ${text.slice(0, 300)}` : ""}`, response.status);
    }
    const contentType = response.headers?.get?.("content-type") || "";
    if (!contentType.includes("text/event-stream") || !response.body?.getReader) {
      const data = await response.json();
      const message = data.choices?.[0]?.message || {};
      return {
        text: message.content || "",
        toolCalls: (message.tool_calls || []).map((call, i) => ({
          id: call.id || `call-${i}`,
          name: call.function?.name,
          args: parseArgs(call.function?.arguments),
        })),
      };
    }
    return this.readStream(response, onToken);
  }

  async readStream(response, onToken) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let text = "";
    const calls = new Map(); // index -> {id, name, argsText}
    const handleData = (json) => {
      const delta = json.choices?.[0]?.delta || {};
      if (typeof delta.content === "string" && delta.content) {
        text += delta.content;
        onToken?.(delta.content);
      }
      for (const call of delta.tool_calls || []) {
        const index = call.index ?? calls.size;
        const slot = calls.get(index) || { id: call.id || `call-${index}`, name: "", argsText: "" };
        if (call.id) slot.id = call.id;
        if (call.function?.name) slot.name = call.function.name;
        if (call.function?.arguments) slot.argsText += call.function.arguments;
        // Gemini streams each tool call whole and without an index: a new
        // call id starts a new call instead of joining the previous one.
        if (call.id && slot.id !== call.id) {
          calls.set(calls.size + 1000, slot);
          calls.set(index, { id: call.id, name: call.function?.name || "", argsText: call.function?.arguments || "" });
        } else {
          calls.set(index, slot);
        }
      }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let split;
      while ((split = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, split).trim();
        buffer = buffer.slice(split + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;
        try { handleData(JSON.parse(payload)); } catch { /* keep going */ }
      }
    }
    return {
      text,
      toolCalls: [...calls.values()].filter((c) => c.name).map((c) => ({
        id: c.id, name: c.name, args: parseArgs(c.argsText),
      })),
    };
  }
}

function parseArgs(raw) {
  if (raw && typeof raw === "object") return raw;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
