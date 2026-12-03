// A parser for the HOCON subset the Open Agentic Web browser profile uses:
// comments (# or //), quoted or bare keys, quoted and triple-quoted strings,
// numbers, booleans, null, objects and arrays. No includes and no
// substitutions - a published network must already be resolved.
//
// parseHocon(text) returns plain JavaScript data, or throws an Error whose
// message names the line that failed.

export function parseHocon(text) {
  const src = String(text);
  let pos = 0;
  let line = 1;

  function fail(message) {
    throw new Error(`HOCON parse error at line ${line}: ${message}`);
  }

  function skipSpaceAndComments() {
    for (;;) {
      const c = src[pos];
      if (c === "\n") { line++; pos++; continue; }
      if (c === " " || c === "\t" || c === "\r" || c === ",") { pos++; continue; }
      if (c === "#" || (c === "/" && src[pos + 1] === "/")) {
        while (pos < src.length && src[pos] !== "\n") pos++;
        continue;
      }
      return;
    }
  }

  function parseString() {
    if (src.startsWith('"""', pos)) {
      const end = src.indexOf('"""', pos + 3);
      if (end === -1) fail("unterminated triple-quoted string");
      const value = src.slice(pos + 3, end);
      line += value.split("\n").length - 1;
      pos = end + 3;
      return value;
    }
    if (src[pos] !== '"') fail("expected a string");
    let out = "";
    pos++;
    while (pos < src.length) {
      const c = src[pos];
      if (c === '"') { pos++; return out; }
      if (c === "\n") fail("unterminated string");
      if (c === "\\") {
        const next = src[pos + 1];
        const escapes = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f" };
        if (next === "u") {
          const hex = src.slice(pos + 2, pos + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("bad unicode escape");
          out += String.fromCharCode(parseInt(hex, 16));
          pos += 6;
          continue;
        }
        if (!(next in escapes)) fail(`bad escape \\${next}`);
        out += escapes[next];
        pos += 2;
        continue;
      }
      out += c;
      pos++;
    }
    fail("unterminated string");
    return out;
  }

  function parseKey() {
    skipSpaceAndComments();
    if (src[pos] === '"') return parseString();
    const match = /^[A-Za-z0-9_.-]+/.exec(src.slice(pos));
    if (!match) fail("expected a key");
    pos += match[0].length;
    return match[0];
  }

  function parseValue() {
    skipSpaceAndComments();
    const c = src[pos];
    if (c === "{") return parseObject();
    if (c === "[") return parseArray();
    if (c === '"') return parseString();
    const rest = src.slice(pos);
    const word = /^[^\s,}\]#]+/.exec(rest);
    if (!word) fail("expected a value");
    const token = word[0];
    pos += token.length;
    if (token === "true") return true;
    if (token === "false") return false;
    if (token === "null") return null;
    if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(token)) return Number(token);
    return token;
  }

  function parseObject() {
    const obj = {};
    pos++; // {
    for (;;) {
      skipSpaceAndComments();
      if (pos >= src.length) fail("unterminated object");
      if (src[pos] === "}") { pos++; return obj; }
      const key = parseKey();
      skipSpaceAndComments();
      if (src[pos] === ":") pos++;
      else if (src[pos] === "=") pos++;
      obj[key] = parseValue();
    }
  }

  function parseArray() {
    const arr = [];
    pos++; // [
    for (;;) {
      skipSpaceAndComments();
      if (pos >= src.length) fail("unterminated array");
      if (src[pos] === "]") { pos++; return arr; }
      arr.push(parseValue());
    }
  }

  skipSpaceAndComments();
  const value = parseValue();
  skipSpaceAndComments();
  if (pos < src.length) fail("trailing content after the document");
  return value;
}

// Expand {placeholder} references in an agent's instructions from the
// network's commondefs.replacement_strings. Expansion happens once: a
// replacement string that itself contains a {placeholder} is left as is,
// matching the reference build's rule.
export function expandInstructions(text, replacements) {
  if (!replacements) return String(text || "");
  return String(text || "").replace(/\{([A-Za-z0-9_.-]+)\}/g, (whole, name) =>
    Object.prototype.hasOwnProperty.call(replacements, name) ? replacements[name] : whole);
}
