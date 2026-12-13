/**
 * Which kept request the one on screen is, worked out in the page so that typing costs nothing: the list is fetched once. Pure, and
 * tested against the server's own rule (src/core/history.ts), which decides what two equal requests are. Save as asks the server again.
 */
const sorted = (v) => (Array.isArray(v) ? v.map(sorted)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const blank = (v) => v === "" || v === null || v === undefined;

/** The four parts of a request in one shape: empty parts and empty query values dropped, a form's values as text. */
export function normalizeRequest(input, form) {
  const src = isObject(input) ? input : {};
  const out = {};
  for (const k of ["path_params", "query", "headers", "body"]) {
    let v = src[k];
    if (v === undefined) continue;
    if (isObject(v) && k === "query") v = Object.fromEntries(Object.entries(v).filter(([, x]) => !blank(x)));
    if (isObject(v) && k === "body" && form) v = Object.fromEntries(Object.entries(v).filter(([, x]) => !blank(x)).map(([n, x]) => [n, typeof x === "object" ? x : String(x)]));
    if (k !== "body" && isObject(v) && !Object.keys(v).length) continue;
    out[k] = v;
  }
  return sorted(out);
}

// Each kept request is put in shape once for a list, not again at every pause in the typing: they can be large.
const keys = new WeakMap();
const keyOf = (p, form) => keys.get(p)?.[form] ?? (keys.set(p, { ...keys.get(p), [form]: JSON.stringify(normalizeRequest(p.request, form)) }), keys.get(p)[form]);

/**
 * The saved payload with this content, or null: the example first, then a user defined one; among equals the first listed, as the
 * server picks. `list` is what /api/ui/payload/marks answers.
 */
export function findMatch(list, request, form) {
  if (!list || !request) return null;
  const wanted = JSON.stringify(normalizeRequest(request, form));
  const same = (p) => keyOf(p, form) === wanted;
  const example = list.payloads.find((p) => p.example && same(p));
  if (example) return { type: "example", id: example.id, number: example.number };
  const saved = list.payloads.find(same);
  return saved ? { type: "user defined", id: saved.id, number: saved.number } : null;
}
