import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { cachedRead, deepFreeze, stats } from "./filecache.js";
import type { Endpoint } from "./types.js";

/**
 * $ref into a collection's shared schemas.
 * The only form accepted is collection-relative: `schemas/<path>.json`, optionally followed by `#/json/pointer`. The same form is used inside the
 * schema files, and a bare `#/...` there means "this file". Everything else (URLs, `..`, absolute or drive paths, backslashes) is rejected by
 * the pattern before any path is built, then the real path is checked to sit inside the real schemas/ folder, which also rules out symlinks.
 * A $ref with sibling keys (description, example) keeps them: the siblings are laid over the referenced schema. No allOf wrapper, because
 * schema learning skips composed schemas.
 * A $ref that cannot be followed (missing, broken JSON, cycle, unsafe) becomes {} (accept anything) and is reported as a problem, so
 * a run never fails to compile and the cause is visible.
 */
const REF = /^(schemas\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\.json)?(#(?:\/.*)?)?$/;
/** Keys whose value is data, not a schema. */
const DATA_KEYS = new Set(["example", "examples", "default", "enum", "const"]);
/** Keys whose value is a map of name -> schema, so the names are not keywords. */
const NAME_MAPS = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

interface CollectionMemo { epoch: string; nodes: Map<string, unknown> }
const memos = new Map<string, CollectionMemo>();

/** Every file under schemas/ read through the file cache; the result changes when any of them does, or one is added or removed. */
export function schemasEpoch(colDir: string): string {
  const dir = join(colDir, "schemas");
  if (!existsSync(dir)) return "";
  const parts: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, n.name);
      if (n.isSymbolicLink()) continue;
      if (n.isDirectory()) walk(p);
      else if (n.name.endsWith(".json")) parts.push(relative(dir, p) + ":" + cachedRead(p, "json").gen);
    }
  };
  walk(dir);
  return parts.join("|");
}

export function hasRef(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(hasRef);
  if (!isObj(node)) return false;
  if (typeof node.$ref === "string") return true;
  return Object.values(node).some(hasRef);
}

class Resolver {
  constructor(private colDir: string, private memo: CollectionMemo, public issues: string[]) {}

  private schemasReal(): string | null { try { return realpathSync(join(this.colDir, "schemas")); } catch { return null; } }

  /** Follow one $ref string seen in `fromFile` (null = an endpoint file). Returns the resolved node. */
  private follow(ref: string, fromFile: string | null, stack: string[], field: string): unknown {
    const m = REF.exec(ref);
    const fileRel = m?.[1];
    const pointer = m?.[2] ?? "";
    if (!m || (!fileRel && !fromFile) || (fileRel && fileRel.split("/").some((s) => s === "." || s === ".."))) {
      this.issues.push(`${field}: $ref "${ref}" is not allowed. Use "schemas/<file>.json" (optionally with #/pointer) inside this collection.`);
      return {};
    }
    let abs = fromFile;
    if (fileRel) {
      abs = join(this.colDir, ...fileRel.split("/"));
      const base = this.schemasReal();
      let real = "";
      try { real = realpathSync(abs); } catch { /* missing */ }
      if (!real || !base) { this.issues.push(`${field}: $ref "${ref}" points to a file that does not exist`); return {}; }
      if (real !== join(base, ...fileRel.split("/").slice(1))) {
        this.issues.push(`${field}: $ref "${ref}" resolves outside collections/<name>/schemas (symlinks are not followed)`);
        return {};
      }
    }
    const key = `${abs}#${pointer}`;
    const label = (k: string) => relative(this.colDir, k.split("#")[0]).split(sep).join("/") + (k.includes("#") && k.split("#")[1] ? "#" + k.split("#")[1] : "");
    if (stack.includes(key)) {
      this.issues.push(`${field}: $ref cycle ${[...stack.slice(stack.indexOf(key)), key].map(label).join(" → ")}. A schema cannot contain itself; this part is left open ({}).`);
      return {};
    }
    const memo = this.memo.nodes.get(key);
    if (memo !== undefined) return memo;
    const file = cachedRead(abs!, "json");
    if (file.data === undefined) { this.issues.push(`${field}: $ref "${ref}": ${file.errs.join("; ")}`); return {}; }
    let target: unknown = file.data;
    if (pointer && pointer !== "#") {
      for (const seg of pointer.slice(2).split("/")) {
        const k = seg.replace(/~1/g, "/").replace(/~0/g, "~");
        target = isObj(target) || Array.isArray(target) ? (target as Obj)[k] : undefined;
      }
      if (target === undefined) { this.issues.push(`${field}: $ref "${ref}": nothing at ${pointer}`); return {}; }
    }
    const before = this.issues.length;
    const out = this.node(target, abs, [...stack, key], field);
    if (this.issues.length === before) this.memo.nodes.set(key, out);   // only clean results are shared, so every endpoint still reports its own problems
    return out;
  }

  /** Copy-on-write: the same object comes back when nothing inside it changed. */
  node(n: unknown, file: string | null, stack: string[], field: string): unknown {
    if (Array.isArray(n)) {
      let out: unknown[] | null = null;
      n.forEach((v, i) => { const r = this.node(v, file, stack, `${field}[${i}]`); if (r !== v) { out ??= n.slice(); out[i] = r; } });
      return out ? Object.freeze(out) : n;
    }
    if (!isObj(n)) return n;
    let base: Obj = n;
    let changed = false;
    const set = (k: string, v: unknown) => { if (!changed) { base = { ...n }; changed = true; } base[k] = v; };
    for (const [k, v] of Object.entries(n)) {
      if (k === "$ref" && typeof v === "string") continue;
      if (DATA_KEYS.has(k)) continue;
      if (NAME_MAPS.has(k) && isObj(v)) {
        let m: Obj | null = null;
        for (const [name, sub] of Object.entries(v)) { const r = this.node(sub, file, stack, `${field}.${k}.${name}`); if (r !== sub) { m ??= { ...v }; m[name] = r; } }
        if (m) set(k, Object.freeze(m));
        continue;
      }
      const r = this.node(v, file, stack, `${field}.${k}`);
      if (r !== v) set(k, r);
    }
    if (typeof n.$ref === "string") {
      const target = this.follow(n.$ref, file, stack, field);
      const { $ref: _drop, ...siblings } = base as Obj;
      if (!isObj(target)) { this.issues.push(`${field}: $ref "${n.$ref}" does not point to a schema object`); return Object.freeze({ ...siblings }); }
      return Object.freeze({ ...target, ...siblings });
    }
    return changed ? Object.freeze(base) : n;
  }
}

/**
 * The endpoint with every schema $ref replaced by the referenced schema. Same object back when it has none. `issues` get a prefix-free message
 * such as `request.body.schema: ...`; the caller adds the endpoint label.
 */
export function resolveEndpoint(ep: Endpoint, colDir: string, epoch: string, issues: string[]): Endpoint {
  let memo = memos.get(colDir);
  if (!memo || memo.epoch !== epoch) { memo = { epoch, nodes: new Map() }; memos.set(colDir, memo); }
  const r = new Resolver(colDir, memo, issues);
  const out: Obj = { ...ep };
  let changed = false;
  const res = (n: unknown, field: string) => r.node(n, null, [], field);
  const req = ep.request as Obj | undefined;
  if (req) {
    const nr: Obj = { ...req };
    let rc = false;
    for (const part of ["path_params", "query"] as const) {
      const m = req[part];
      if (!isObj(m)) continue;
      const nm: Obj = { ...m };
      let mc = false;
      for (const [k, v] of Object.entries(m)) { const x = res(v, `request.${part}.${k}`); if (x !== v) { nm[k] = x; mc = true; } }
      if (mc) { nr[part] = Object.freeze(nm); rc = true; }
    }
    const body = req.body as Obj | undefined;
    if (isObj(body) && body.schema !== undefined) {
      const x = res(body.schema, "request.body.schema");
      if (x !== body.schema) { nr.body = Object.freeze({ ...body, schema: x }); rc = true; }
    }
    if (rc) { out.request = Object.freeze(nr); changed = true; }
  }
  if (ep.responses) {
    const nrs: Record<string, unknown> = { ...ep.responses };
    let rc = false;
    for (const [code, resp] of Object.entries(ep.responses)) {
      if (resp.schema === undefined) continue;
      const x = res(resp.schema, `responses.${code}.schema`);
      if (x !== resp.schema) { nrs[code] = Object.freeze({ ...resp, schema: x }); rc = true; }
    }
    if (rc) { out.responses = Object.freeze(nrs); changed = true; }
  }
  if (!changed) return ep;
  stats().resolved++;
  return deepFreeze(out) as unknown as Endpoint;
}
