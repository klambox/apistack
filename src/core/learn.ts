import { looksLikeSecret } from "./redact.js";

/**
 * Schema learned from real runs. It is kept apart from the contract a human or agent wrote (the "declared" schema):
 * observation never rewrites the declared schema, a human promotes pieces of it one by one.
 *
 * A node counts what it saw, not what it guesses: how many times a position was seen, which types, which string
 * formats, and a couple of sample values. "Required" therefore means "present every time so far".
 */
export interface Node {
  n: number;
  t: Record<string, number>;
  fmt?: Record<string, number>;
  props?: Record<string, Node>;
  items?: Node;
  samples?: unknown[];
}

export interface Slot { runs: number; node: Node }

export interface ObservedFile {
  schema_version: 1;
  endpoint: string;
  updated_at: string;
  runs: { total: number; by_ai: number };
  request?: Slot;
  responses: Record<string, Slot>;
}

export type JsonSchema = Record<string, unknown>;

const MAX_SAMPLES = 2;
const MAX_SAMPLE_CHARS = 80;
const MAX_DEPTH = 12;

const FORMATS: [string, RegExp][] = [
  ["uuid", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i],
  ["date-time", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/],
  ["date", /^\d{4}-\d{2}-\d{2}$/],
  ["email", /^[^\s@]+@[^\s@]+\.[^\s@]+$/],
  ["uri", /^https?:\/\/\S+$/],
];

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v === "object" ? "object" : typeof v;
}

export function emptyNode(): Node { return { n: 0, t: {} }; }

/** Adds one observed value. `keepSamples` is false for production, where only types may be learned. */
export function merge(node: Node, value: unknown, keepSamples: boolean, depth = 0): Node {
  node.n++;
  const t = typeOf(value);
  node.t[t] = (node.t[t] ?? 0) + 1;
  if (depth >= MAX_DEPTH) return node;
  if (t === "object") {
    node.props ??= {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) merge((node.props[k] ??= emptyNode()), v, keepSamples, depth + 1);
  } else if (t === "array") {
    node.items ??= emptyNode();
    for (const v of value as unknown[]) merge(node.items, v, keepSamples, depth + 1);
  } else if (t === "string") {
    const s = value as string;
    const f = FORMATS.find(([, re]) => re.test(s))?.[0];
    if (f) (node.fmt ??= {})[f] = (node.fmt?.[f] ?? 0) + 1;
    addSample(node, s, keepSamples);
  } else if (t === "integer" || t === "number" || t === "boolean") addSample(node, value, keepSamples);
  return node;
}

function addSample(node: Node, v: unknown, keep: boolean) {
  if (!keep) return;
  if (typeof v === "string" && (v.length > MAX_SAMPLE_CHARS || v.includes("[redacted]") || looksLikeSecret(v))) return;
  node.samples ??= [];
  if (node.samples.length < MAX_SAMPLES && !node.samples.some((x) => x === v)) node.samples.push(v);
}

/** Converts what was observed into a JSON Schema. Integer plus number collapses to number. */
export function toSchema(node: Node): JsonSchema {
  const names = Object.keys(node.t).filter((k) => k !== "integer" || !("number" in node.t));
  const types = names.length ? names : ["null"];
  const s: JsonSchema = { type: types.length === 1 ? types[0] : types };
  const strings = node.t.string ?? 0;
  if (strings > 0 && node.fmt) {
    const full = Object.entries(node.fmt).find(([, c]) => c === strings);
    if (full) s.format = full[0];
  }
  const objects = node.t.object ?? 0;
  if (node.props && objects > 0) {
    s.properties = Object.fromEntries(Object.entries(node.props).map(([k, v]) => [k, toSchema(v)]));
    const required = Object.entries(node.props).filter(([, v]) => v.n === objects).map(([k]) => k);
    if (required.length) s.required = required;
  }
  if (node.items && (node.t.array ?? 0) > 0) s.items = toSchema(node.items);
  return s;
}

export function emptyObserved(endpoint: string): ObservedFile {
  return { schema_version: 1, endpoint, updated_at: new Date().toISOString(), runs: { total: 0, by_ai: 0 }, responses: {} };
}

export function sampleOf(node: Node): unknown { return node.samples?.[0]; }

// ---------- comparing observed with declared ----------

export interface Diff {
  /** Dotted path, "[]" for array items, "" for the root. */
  path: string;
  kind: "undeclared" | "missing_in_declared" | "type_mismatch";
  observed: JsonSchema;
  declared_types?: string[];
}

const typesOf = (s: JsonSchema): string[] => (Array.isArray(s.type) ? (s.type as string[]) : typeof s.type === "string" ? [s.type] : []);
const covers = (declared: string[], t: string) => declared.includes(t) || (t === "integer" && declared.includes("number"));
// Declared schemas that use composition cannot be compared field by field; leave them to their author.
const COMPOSED = ["oneOf", "anyOf", "allOf", "$ref", "not", "if", "then", "else"];
const isComposed = (s: JsonSchema) => COMPOSED.some((k) => k in s);

export function diffSchemas(declared: JsonSchema | undefined, observed: JsonSchema): Diff[] {
  if (!declared || Object.keys(declared).length === 0) return [{ path: "", kind: "undeclared", observed }];
  const out: Diff[] = [];
  const walk = (d: JsonSchema, o: JsonSchema, path: string) => {
    if (isComposed(d)) return;
    const dt = typesOf(d);
    const ot = typesOf(o);
    if (dt.length && ot.some((t) => !covers(dt, t))) out.push({ path, kind: "type_mismatch", observed: o, declared_types: dt });
    const dp = d.properties as Record<string, JsonSchema> | undefined;
    const op = o.properties as Record<string, JsonSchema> | undefined;
    if (op) {
      for (const [k, os] of Object.entries(op)) {
        const child = path ? `${path}.${k}` : k;
        if (!dp || !(k in dp)) out.push({ path: child, kind: "missing_in_declared", observed: os });
        else walk(dp[k] as JsonSchema, os, child);
      }
    }
    if (o.items && d.items && typeof d.items === "object") walk(d.items as JsonSchema, o.items as JsonSchema, `${path}[]`);
    else if (o.items && !d.items && ot.includes("array") && dt.includes("array")) out.push({ path: `${path}[]`, kind: "missing_in_declared", observed: o.items as JsonSchema });
  };
  walk(declared, observed, "");
  return out;
}

function segments(path: string): string[] {
  if (!path) return [];
  const out: string[] = [];
  for (const part of path.split(".")) {
    const m = /^(.*?)((?:\[\])*)$/.exec(part);
    if (m && m[1]) out.push(m[1]);
    for (let i = 0; i < (m?.[2].length ?? 0) / 2; i++) out.push("[]");
  }
  return out;
}

/** Applies chosen diffs to a copy of the declared schema. The caller recomputes diffs; it never trusts client input. */
export function applyDiffs(declared: JsonSchema | undefined, diffs: Diff[], observedRoot: JsonSchema): JsonSchema {
  if (diffs.some((d) => d.kind === "undeclared")) return structuredClone(observedRoot);
  const root = structuredClone(declared ?? {}) as JsonSchema;
  for (const d of diffs) {
    const segs = segments(d.path);
    if (d.kind === "type_mismatch") {
      const target = walkTo(root, segs);
      if (target) target.type = mergeTypes(typesOf(target), typesOf(d.observed));
      continue;
    }
    const last = segs[segs.length - 1];
    const parent = walkTo(root, segs.slice(0, -1));
    if (!parent || last === undefined) continue;
    if (last === "[]") { parent.items = structuredClone(d.observed); continue; }
    const props = ((parent.properties as Record<string, JsonSchema> | undefined) ??= {});
    props[last] = structuredClone(d.observed);
    // Only add to required when the observed parent says it was always present.
    const parentObs = findObserved(observedRoot, segs.slice(0, -1));
    if ((parentObs?.required as string[] | undefined)?.includes(last)) {
      const req = new Set([...((parent.required as string[] | undefined) ?? []), last]);
      parent.required = [...req];
    }
  }
  return root;
}

function walkTo(root: JsonSchema, segs: string[]): JsonSchema | undefined {
  let cur: JsonSchema | undefined = root;
  for (const s of segs) {
    if (!cur) return undefined;
    cur = s === "[]" ? (cur.items as JsonSchema | undefined) : ((cur.properties as Record<string, JsonSchema> | undefined)?.[s]);
  }
  return cur;
}
const findObserved = walkTo;

function mergeTypes(a: string[], b: string[]): string | string[] {
  const all = [...new Set([...a, ...b])].filter((t) => !(t === "integer" && (a.includes("number") || b.includes("number"))));
  return all.length === 1 ? all[0] : all;
}
