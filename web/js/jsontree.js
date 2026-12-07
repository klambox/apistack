// Exact JSON positions read from the syntax tree CodeMirror already keeps. Unlike pathAt in editor.js (which writes schema-style paths such as
// lines[].sku for the schema tables), these paths are exact JSONPath in the dialect of src/core/jsonpath.ts: $.body.lines[0].sku, $.body['a b'].
const CM = () => window.CM;
const SCALAR = new Set(["String", "Number", "True", "False", "Null"]);
const punct = /^[\[\]{}:,]$/;
const PLAIN = /^[A-Za-z0-9_-]+$/;

const keyOf = (state, prop) => { const n = prop.firstChild; if (!n || n.name !== "PropertyName") return null; try { return JSON.parse(state.doc.sliceString(n.from, n.to)); } catch { return null; } };
const valueAfter = (n) => { for (let c = n; c; c = c.nextSibling) if (!c.type.isError && !punct.test(c.name) && c.name !== "PropertyName") return c; return null; };
/** One path segment, or null when the key cannot be written in the small dialect (a quote inside it). */
const seg = (key) => (PLAIN.test(key) ? "." + key : key.includes("'") ? null : `['${key}']`);

/** Every scalar value in the document: { path, key, from, to, kind, value, line }. `key` is the nearest property name above it. */
export function leaves(state) {
  const out = [];
  const visit = (node, path, key) => {
    if (!node || path === null) return;
    if (SCALAR.has(node.name)) {
      let value; try { value = JSON.parse(state.doc.sliceString(node.from, node.to)); } catch { return; }
      out.push({ path, key, from: node.from, to: node.to, kind: node.name === "String" ? "string" : node.name === "Number" ? "number" : node.name === "Null" ? "null" : "boolean", value, line: state.doc.lineAt(node.from).number });
    } else if (node.name === "Object") {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.name !== "Property") continue;
        const k = keyOf(state, c); if (k === null) continue;
        const s = seg(k); if (s === null) continue;
        visit(valueAfter(c.firstChild?.nextSibling ?? null), path + s, k);
      }
    } else if (node.name === "Array") {
      let i = 0;
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.type.isError || punct.test(c.name)) continue;
        visit(c, `${path}[${i}]`, key); i++;
      }
    }
  };
  visit(CM().syntaxTree(state).topNode.firstChild, "$", null);
  return out;
}

/** The scalar whose line holds `pos` (the first one when a line has several), or null. */
export function leafOnLine(state, lineNo) { return leaves(state).find((l) => l.line === lineNo) ?? null; }
