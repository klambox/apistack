import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseDocument, stringify } from "yaml";
import { cachedRead } from "./filecache.js";
import { slugify, loadWorkspace, walkEndpoints } from "./workspace.js";
import type { Endpoint } from "./types.js";
import { writeAtomic } from "./atomic.js";

/**
 * `apistack schemas dedupe`: move big schemas that appear more than once out of endpoint files into collections/<name>/schemas/*.json and put a $ref in their place.
 * The plan is built in memory and proved equal (every touched endpoint, with its $refs followed, is the same as before) before anything is written.
 * After writing, the real loader runs again and the same comparison is repeated; any difference puts every file back.
 */
export interface DedupeOptions { collection?: string; apply?: boolean; includeVerified?: boolean; minKb?: number }
export interface DedupeCollectionReport {
  collection: string;
  before: { bytes: number; files: number };
  after: { bytes: number; files: number };
  schemas: { file: string; bytes: number; used_by: string[] }[];
  /** Endpoints left alone, with the reason (marks, verified, broken). */
  skipped: { endpoint: string; file: string; bytes: number; why: string }[];
  changed: string[];
}
export interface DedupeReport { applied: boolean; collections: DedupeCollectionReport[] }

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const DATA_KEYS = new Set(["example", "examples", "default", "enum", "const"]);
const NAME_MAPS = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]);
const PROTECT_MARKS = ["human_verified", "do_not_modify"];

export function canon(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  if (isObj(v)) return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}";
  return JSON.stringify(v) ?? "null";
}

/** Where schemas sit in an endpoint, as paths from the document root. */
function positions(ep: Obj): (string | number)[][] {
  const out: (string | number)[][] = [];
  const req = ep.request as Obj | undefined;
  if (isObj(req)) {
    for (const part of ["path_params", "query"]) if (isObj(req[part])) for (const k of Object.keys(req[part] as Obj)) out.push(["request", part, k]);
    if (isObj(req.body) && isObj((req.body as Obj).schema)) out.push(["request", "body", "schema"]);
  }
  if (isObj(ep.responses)) for (const [c, r] of Object.entries(ep.responses)) if (isObj(r) && isObj(r.schema)) out.push(["responses", c, "schema"]);
  return out;
}

const at = (root: unknown, path: (string | number)[]): unknown => path.reduce<unknown>((n, k) => (n as Obj | undefined)?.[k as string], root);
function setAt(root: unknown, path: (string | number)[], v: unknown) { (at(root, path.slice(0, -1)) as Obj)[path[path.length - 1] as string] = v; }

/** Every schema node under `node` (itself first), with its path. A node that is only a $ref is not worth moving. */
function visit(node: unknown, path: (string | number)[], fn: (n: Obj, p: (string | number)[]) => void) {
  if (Array.isArray(node)) { node.forEach((v, i) => visit(v, [...path, i], fn)); return; }
  if (!isObj(node)) return;
  if (!(Object.keys(node).length === 1 && typeof node.$ref === "string")) fn(node, path);
  for (const [k, v] of Object.entries(node)) {
    if (DATA_KEYS.has(k)) continue;
    if (NAME_MAPS.has(k) && isObj(v)) { for (const [name, sub] of Object.entries(v)) visit(sub, [...path, k, name], fn); continue; }
    visit(v, [...path, k], fn);
  }
}

interface Doc { id: string; data: Obj; editable: boolean; root?: boolean }
interface Repl { doc: Doc; path: (string | number)[]; ref: string }

function expand(node: unknown, made: Map<string, Obj>): unknown {
  if (Array.isArray(node)) return node.map((v) => expand(v, made));
  if (!isObj(node)) return node;
  if (Object.keys(node).length === 1 && typeof node.$ref === "string" && made.has(node.$ref)) return expand(made.get(node.$ref), made);
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, DATA_KEYS.has(k) ? v : expand(v, made)]));
}

function nameFor(node: Obj, path: (string | number)[], docId: string): string {
  const title = typeof node.title === "string" ? slugify(node.title) : "";
  if (title) return title;
  const last = path[path.length - 1];
  const prev = path[path.length - 2];
  if (prev === "properties" && typeof last === "string") return slugify(last);
  if (last === "items" && typeof prev === "string") return slugify(prev) + "-item";
  const bit = path[0] === "responses" ? "response-" + String(path[1]) : path[1] === "body" ? "request" : String(path[1] ?? "schema") + "-" + String(path[2] ?? "");
  return slugify(`${docId}-${bit}`);
}

export function dedupe(root: string, opts: DedupeOptions = {}): DedupeReport {
  const minBytes = Math.max(1, (opts.minKb ?? 1) * 1024);
  const ws = loadWorkspace(root);
  const report: DedupeReport = { applied: !!opts.apply, collections: [] };
  if (opts.collection && !ws.collections.some((c) => c.meta.name === opts.collection)) throw new Error(`No collection "${opts.collection}" in this workspace (have: ${ws.collections.map((c) => c.meta.name).join(", ") || "none"}).`);
  for (const c of ws.collections) {
    if (opts.collection && c.meta.name !== opts.collection) continue;
    const colDir = join(root, "collections", c.meta.name);
    const schDir = join(colDir, "schemas");
    const found = walkEndpoints(join(colDir, "endpoints"));
    const before = { bytes: 0, files: found.files.length };
    const skipped: DedupeCollectionReport["skipped"] = [];
    const docs: Doc[] = [];
    const fileOf = new Map<string, string>(), textOf = new Map<string, string>();
    for (const { file } of found.files) {
      const size = statSync(file).size; before.bytes += size;
      const r = cachedRead<Endpoint>(file, "endpoint");
      const base = file.split(/[\\/]/).pop()!;
      if (!r.data) { skipped.push({ endpoint: base, file, bytes: size, why: "does not load (see apistack info)" }); continue; }
      const ep = r.data;
      const marks = (ep.marks ?? []).filter((m) => PROTECT_MARKS.includes(m));
      const why = marks.length ? `marked ${marks.join(", ")}` : ep.status === "verified" && !opts.includeVerified ? "status: verified (use --include-verified to allow)" : "";
      if (why) { skipped.push({ endpoint: ep.id, file, bytes: size, why }); continue; }
      docs.push({ id: ep.id, data: structuredClone(ep) as unknown as Obj, editable: true });
      fileOf.set(ep.id, file); textOf.set(ep.id, readFileSync(file, "utf8"));
    }
    const originals = new Map(docs.map((d) => [d.id, canon(d.data)]));
    // Schemas already in schemas/: an identical one is reused rather than copied again.
    const existing = new Map<string, string>();   // canon -> "schemas/x.json"
    const known = new Map<string, Obj>();         // "schemas/x.json" -> content, for the equality proof
    const names = new Set<string>();
    let existingBytes = 0, existingFiles = 0;
    if (existsSync(schDir)) for (const n of readdirSync(schDir)) if (n.endsWith(".json")) {
      names.add(n.slice(0, -5)); existingFiles++; existingBytes += statSync(join(schDir, n)).size;
      const r = cachedRead(join(schDir, n), "json");
      if (isObj(r.data)) { existing.set(canon(r.data), `schemas/${n}`); known.set(`schemas/${n}`, r.data); }
    }
    before.bytes += existingBytes; before.files += existingFiles;

    const made = new Map<string, Obj>(), madeDocs: Doc[] = [], repls: Repl[] = [], usedBy = new Map<string, Set<string>>();
    for (let guard = 0; guard < 200; guard++) {
      const groups = new Map<string, { size: number; node: Obj; locs: { doc: Doc; path: (string | number)[] }[] }>();
      // Only endpoint files are searched. What sits inside a schema already moved stays there: splitting it again would only scatter one schema over many tiny files.
      for (const doc of docs) {
        for (const p of positions(doc.data)) visit(at(doc.data, p), p, (node, path) => {
          const key = canon(node);
          if (key.length < minBytes) return;
          const g = groups.get(key) ?? { size: key.length, node, locs: [] };
          g.locs.push({ doc, path }); groups.set(key, g);
        });
      }
      let best: [string, typeof groups extends Map<string, infer V> ? V : never] | undefined;
      for (const e of groups) {
        if (e[1].locs.length < 2 && !existing.has(e[0])) continue;
        if (!best || e[1].size > best[1].size || (e[1].size === best[1].size && e[1].locs.length > best[1].locs.length)) best = e;
      }
      if (!best) break;
      const [key, g] = best;
      let ref = existing.get(key);
      if (!ref) {
        let name = nameFor(g.node, g.locs[0].path, g.locs[0].doc.id) || "schema";
        for (let i = 2; names.has(name); i++) name = name.replace(/-\d+$/, "") + "-" + i;
        names.add(name); ref = `schemas/${name}.json`;
        const data = structuredClone(g.node);
        made.set(ref, data); known.set(ref, data); madeDocs.push({ id: name, data, editable: true, root: true }); existing.set(key, ref);
      }
      for (const l of g.locs) {
        setAt(l.doc.data, l.path, { $ref: ref });
        if (!l.doc.root) repls.push({ doc: l.doc, path: l.path, ref });
        (usedBy.get(ref) ?? usedBy.set(ref, new Set()).get(ref)!).add(l.doc.root ? "schemas/" + l.doc.id + ".json" : l.doc.id);
      }
    }
    // Pre-write proof: with the new files followed, each touched endpoint is exactly what it was.
    const changedDocs = docs.filter((d) => canon(d.data) !== originals.get(d.id));
    for (const d of changedDocs) {
      if (canon(expand(d.data, known)) !== originals.get(d.id)) throw new Error(`dedupe would change ${c.meta.name}/${d.id}; nothing was written. This is a bug, please report it.`);
    }
    const jsonOf = (d: Obj) => JSON.stringify(d, null, 2) + "\n";
    const schemaBytes = madeDocs.reduce((n, d) => n + jsonOf(d.data).length, 0);
    const after = {
      bytes: before.bytes - changedDocs.reduce((n, d) => n + textOf.get(d.id)!.length, 0) + changedDocs.reduce((n, d) => n + stringify(d.data).length, 0) + schemaBytes,
      files: before.files + madeDocs.length,
    };
    const entry: DedupeCollectionReport = {
      collection: c.meta.name, before, after, skipped,
      changed: changedDocs.map((d) => d.id),
      schemas: madeDocs.map((d) => ({ file: `schemas/${d.id}.json`, bytes: jsonOf(d.data).length, used_by: [...(usedBy.get(`schemas/${d.id}.json`) ?? [])].sort() })),
    };
    report.collections.push(entry);
    if (!opts.apply || !changedDocs.length) continue;

    // Write: schemas first (an endpoint never points at a file that is not there yet), then endpoints edited in place so comments survive.
    const resolvedBefore = new Map(c.endpoints.map((e) => [e.id, canon(e)]));
    const created: string[] = [];
    try {
      mkdirSync(schDir, { recursive: true });
      for (const d of madeDocs) { const f = join(schDir, d.id + ".json"); mkdirSync(dirname(f), { recursive: true }); writeAtomic(f, jsonOf(d.data), "utf8"); created.push(f); }
      for (const d of changedDocs) {
        const doc = parseDocument(textOf.get(d.id)!);
        for (const r of repls.filter((x) => x.doc === d)) doc.setIn(r.path, doc.createNode({ $ref: r.ref }));
        writeAtomic(fileOf.get(d.id)!, doc.toString(), "utf8");
      }
      const w2 = loadWorkspace(root);
      const c2 = w2.collections.find((x) => x.meta.name === c.meta.name)!;
      const newProblems = w2.problems.filter((p) => !ws.problems.includes(p));
      if (newProblems.length) throw new Error(`the result does not load cleanly: ${newProblems[0]}`);
      for (const d of changedDocs) {
        const now = c2.endpoints.find((e) => e.id === d.id);
        if (!now || canon(now) !== resolvedBefore.get(d.id)) throw new Error(`${d.id} would not be the same after the change`);
      }
    } catch (e) {
      // Put back every endpoint we may have touched. One that could not be written in the first place may not be writable now either; that is not a second failure.
      const stuck: string[] = [];
      for (const id of changedDocs.map((d) => d.id)) {
        try { if (readFileSync(fileOf.get(id)!, "utf8") !== textOf.get(id)) writeAtomic(fileOf.get(id)!, textOf.get(id)!, "utf8"); } catch { stuck.push(id); }
      }
      for (const f of created) rmSync(f, { force: true });
      throw new Error(`dedupe was rolled back${stuck.length ? ` except ${stuck.join(", ")}, which could not be restored (check them)` : ", every file is as before"}: ${(e as Error).message}`);
    }
  }
  return report;
}

export function formatDedupe(r: DedupeReport): string {
  const kb = (n: number) => `${Math.round(n / 1024)} KB`;
  const lines: string[] = [];
  for (const c of r.collections) {
    lines.push(`${c.collection}: ${kb(c.before.bytes)} in ${c.before.files} file(s) -> ${kb(c.after.bytes)} in ${c.after.files} file(s)${r.applied ? "" : " (estimate)"}`);
    if (!c.schemas.length) lines.push("  nothing repeated big enough to move");
    for (const s of c.schemas) lines.push(`  ${r.applied ? "wrote" : "would write"} ${s.file} (${kb(s.bytes)}), used by ${s.used_by.join(", ")}`);
    if (c.changed.length) lines.push(`  ${r.applied ? "changed" : "would change"} ${c.changed.length} endpoint file(s): ${c.changed.join(", ")}`);
    for (const s of c.skipped) lines.push(`  left alone: ${s.endpoint} (${kb(s.bytes)}), ${s.why}`);
  }
  if (!r.applied && r.collections.some((c) => c.changed.length)) lines.push("", "This was a dry run. Nothing was written. Run again with --apply to do it.");
  return lines.join("\n");
}
