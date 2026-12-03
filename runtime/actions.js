// The site-action registry: how a website's own operations become tools an
// agent may call, following section 3.1 of the Open Agentic Web MVP spec.
//
// A site registers each action with a name, a purpose, a JSON Schema for
// its inputs, an effect classification (read / write / irreversible) and a
// handler. The runtime validates arguments against the schema before
// anything runs, asks the visitor to confirm irreversible actions first,
// and reports every call as a receipt:
//   {status: "succeeded", result}  the handler returned
//   {status: "succeeded", result: {ok: false, reason}}  the site refused
//   {status: "cancelled"}          the visitor declined the confirmation
//   {status: "unknown", error}     it threw or timed out; it may have run
//
// Registration is strict, mirroring the reference runtime's rules: names
// start with a letter and use letters, digits, "_" or "-", up to 80
// characters; schemas use only the allowed keywords, at most 8 levels deep.

const ALLOWED_KEYWORDS = new Set([
  "type", "properties", "required", "additionalProperties", "items", "enum",
  "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems",
  "format", "title", "description", "default",
]);

const EFFECTS = new Set(["read", "write", "irreversible"]);
const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/;

export function checkSchema(schema, path = "schema", depth = 0) {
  if (depth > 8) throw new Error(`${path}: schema is deeper than 8 levels.`);
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    throw new Error(`${path}: schema must be an object.`);
  }
  for (const key of Object.keys(schema)) {
    if (!ALLOWED_KEYWORDS.has(key) && !key.startsWith("x-")) {
      throw new Error(`${path}: keyword "${key}" is not allowed in action schemas.`);
    }
  }
  if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) {
    throw new Error(`${path}: additionalProperties may only be false.`);
  }
  if (schema.format !== undefined && !["date", "email"].includes(schema.format)) {
    throw new Error(`${path}: format may only be "date" or "email".`);
  }
  if (schema.properties) {
    for (const [name, sub] of Object.entries(schema.properties)) {
      checkSchema(sub, `${path}.properties.${name}`, depth + 1);
    }
  }
  if (schema.items) checkSchema(schema.items, `${path}.items`, depth + 1);
}

// Validate arguments against a schema. Returns an error string, or null
// when the arguments pass. The message names the failing argument, the way
// the reference runtime reports it to the model.
export function validateArgs(schema, args, path = "arguments") {
  if (!schema || typeof schema !== "object") return null;
  const type = schema.type;
  if (schema.enum && !schema.enum.some((v) => JSON.stringify(v) === JSON.stringify(args))) {
    return `${path}: must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}.`;
  }
  if (type === "object") {
    if (!args || typeof args !== "object" || Array.isArray(args)) return `${path}: must be an object.`;
    const props = schema.properties || {};
    for (const name of schema.required || []) {
      if (!(name in args)) return `${path}.${name}: is required.`;
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(args)) {
        if (!(key in props)) return `${path}.${key}: is not an accepted argument.`;
      }
    }
    for (const [name, sub] of Object.entries(props)) {
      if (name in args && args[name] !== undefined) {
        const err = validateArgs(sub, args[name], `${path}.${name}`);
        if (err) return err;
      }
    }
    return null;
  }
  if (type === "array") {
    if (!Array.isArray(args)) return `${path}: must be an array.`;
    if (schema.minItems !== undefined && args.length < schema.minItems) return `${path}: needs at least ${schema.minItems} item(s).`;
    if (schema.maxItems !== undefined && args.length > schema.maxItems) return `${path}: allows at most ${schema.maxItems} item(s).`;
    if (schema.items) {
      for (let i = 0; i < args.length; i++) {
        const err = validateArgs(schema.items, args[i], `${path}[${i}]`);
        if (err) return err;
      }
    }
    return null;
  }
  if (type === "string") {
    if (typeof args !== "string") return `${path}: must be a string.`;
    if (schema.minLength !== undefined && args.length < schema.minLength) return `${path}: is shorter than ${schema.minLength} characters.`;
    if (schema.maxLength !== undefined && args.length > schema.maxLength) return `${path}: is longer than ${schema.maxLength} characters.`;
    if (schema.format === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(args)) return `${path}: must be a date as YYYY-MM-DD.`;
    if (schema.format === "email" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(args)) return `${path}: must be an email address.`;
    return null;
  }
  if (type === "integer" || type === "number") {
    if (typeof args !== "number" || Number.isNaN(args)) return `${path}: must be a number.`;
    if (type === "integer" && !Number.isInteger(args)) return `${path}: must be a whole number.`;
    if (schema.minimum !== undefined && args < schema.minimum) return `${path}: must be at least ${schema.minimum}.`;
    if (schema.maximum !== undefined && args > schema.maximum) return `${path}: must be at most ${schema.maximum}.`;
    return null;
  }
  if (type === "boolean") {
    if (typeof args !== "boolean") return `${path}: must be true or false.`;
    return null;
  }
  return null;
}

export function cloneData(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export class ActionRegistry {
  constructor() {
    this.entries = new Map(); // ref -> entry
    this.discoveryIssues = [];
    this.onChange = null;
  }

  key(scope, name) {
    return `${scope.base}::${scope.network}::${name}`;
  }

  ref(scope, name) {
    return { scope: { base: scope.base, network: scope.network }, name };
  }

  register(scope, definition, executor) {
    if (!definition || typeof definition !== "object") throw new Error("Action definition must be an object.");
    const { name, description, inputSchema, outputSchema, effect } = definition;
    if (!NAME_RE.test(name || "")) throw new Error(`Action name "${name}" is not valid.`);
    if (!EFFECTS.has(effect)) throw new Error(`Action ${name}: effect must be read, write or irreversible.`);
    checkSchema(inputSchema || { type: "object", properties: {}, additionalProperties: false }, `${name}.inputSchema`);
    if (outputSchema) checkSchema(outputSchema, `${name}.outputSchema`);
    const execute = executor || definition.execute;
    if (typeof execute !== "function") throw new Error(`Action ${name}: no execute function.`);
    const key = this.key(scope, name);
    const entry = {
      ref: this.ref(scope, name),
      scope: { base: scope.base, network: scope.network },
      name,
      description: description || "",
      inputSchema: inputSchema || { type: "object", properties: {}, additionalProperties: false },
      outputSchema: outputSchema || null,
      effect,
      availability: definition.availability || "local-only",
      callerOrigins: definition.callerOrigins || [],
      confirmsInWindow: Boolean(definition.confirmsInWindow),
      timeoutMs: definition.timeoutMs || 180000,
      execute,
      origin: scope.origin || scope.base,
    };
    this.entries.set(key, entry);
    this.onChange?.();
    return entry.ref;
  }

  get(ref) {
    return this.entries.get(this.key(ref.scope, ref.name)) || null;
  }

  catalog(scope) {
    return [...this.entries.values()].filter(
      (e) => e.scope.base === scope.base && e.scope.network === scope.network,
    );
  }

  // Prepare a call: resolve the entry and validate the arguments. Returns
  // {entry, args} or {error} - on error nothing may run.
  prepare({ action, arguments: args }) {
    const entry = this.get(action);
    if (!entry) return { error: `Unknown action "${action?.name}".` };
    const clean = cloneData(args || {});
    const err = validateArgs(entry.inputSchema, clean);
    if (err) return { error: err.replace(/^arguments/, "Invalid arguments") };
    return { entry, args: clean };
  }

  // Execute a prepared call. `confirm` is the runtime's confirmation hook:
  // it receives the items and resolves true or false. It is consulted for
  // irreversible actions only, before anything runs.
  async execute(plan, confirm, requestId) {
    const { entry, args } = plan;
    if (entry.effect === "irreversible" && !entry.confirmsInWindow) {
      const approved = confirm
        ? await confirm([{ action: entry.name, description: entry.description, origin: entry.origin, effect: entry.effect, arguments: args }])
        : false;
      if (!approved) return { status: "cancelled" };
    }
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => entry.execute(args, { requestId })),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Action ${entry.name} timed out.`)), entry.timeoutMs);
        }),
      ]);
      if (result === undefined) return { status: "unknown", error: `Action ${entry.name} returned nothing.` };
      const data = cloneData(result);
      const size = JSON.stringify(data)?.length || 0;
      if (size > 65536) return { status: "unknown", error: `Action ${entry.name} returned more than 64 KB.` };
      return { status: "succeeded", result: data };
    } catch (error) {
      return { status: "unknown", error: error?.message || String(error) };
    } finally {
      clearTimeout(timer);
    }
  }
}
