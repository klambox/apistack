// A forgiving JSON pretty-printer. JSON.parse cannot format a response that was cut at the size limit (it has no closing brackets), so this walks
// the text instead: it keeps strings and numbers exactly as written, drops the whitespace between tokens and lays out one value per line.
// For valid JSON the result matches JSON.stringify(value, null, 2). Returns null when the text does not look like a JSON object or array.
export function prettyLoose(text) {
  const s = String(text).trim();
  if (!/^[[{]/.test(s)) return null;
  const nl = (n) => "\n" + "  ".repeat(n);
  let out = "", depth = 0, i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"') {   // a string, up to its closing quote (or the end of the text when it was cut inside it)
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
      out += s.slice(i, j + 1); i = j + 1; continue;
    }
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === "{" || ch === "[") {
      let j = i + 1; while (j < s.length && /\s/.test(s[j])) j++;
      if (s[j] === (ch === "{" ? "}" : "]")) { out += ch + s[j]; i = j + 1; continue; }   // an empty object or array stays on one line
      depth++; out += ch + nl(depth); i++; continue;
    }
    if (ch === "}" || ch === "]") { depth = Math.max(0, depth - 1); out += nl(depth) + ch; i++; continue; }
    if (ch === ",") { out += "," + nl(depth); i++; continue; }
    if (ch === ":") { out += ": "; i++; continue; }
    out += ch; i++;
  }
  return out;
}
