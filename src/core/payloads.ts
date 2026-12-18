import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { parse } from "yaml";
import { validate } from "./schemas.js";
import { memoFile } from "./memofile.js";
import { duplicateNumbers } from "./sequence.js";
import { ensureGitignore, historyDir, normalizeRequest, prune, pruneAllHistory, requestId, runCounts } from "./history.js";
import { COLLECTION_NAME, ENDPOINT_ID, hashOf } from "./service/shared.js";

/**
 * The payload files of a workspace. They are read only when asked for, never as part of loading the workspace, so they cost
 * nothing per request and do not count toward the workspace size limit. Every path part is checked here before it is joined.
 */
export interface PayloadRequest { path_params?: Record<string, unknown>; query?: Record<string, unknown>; headers?: Record<string, string>; body?: unknown }
export interface Payload {
  schema_version: 1; id: string; number?: number; name?: string; note?: string; tags?: string[];
  saved_by: "human" | "ai"; example?: boolean; created_at: string; updated_at: string; request: PayloadRequest;
}
export type StoredPayload = Payload & { hash: string };

export const PAYLOAD_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const MAX_PAYLOAD_BYTES = 256 * 1024;

export function payloadDir(root: string, collection: string, endpoint: string): string {
  if (!COLLECTION_NAME.test(collection)) throw new Error("Invalid collection name");
  if (!ENDPOINT_ID.test(endpoint)) throw new Error("Invalid endpoint id");
  return join(root, "payloads", collection, endpoint);
}

export function payloadFile(root: string, collection: string, endpoint: string, id: string): string {
  if (!PAYLOAD_ID.test(id)) throw new Error("Invalid payload id");
  return join(payloadDir(root, collection, endpoint), `${id}.yaml`);
}

const yamlNames = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".yaml")).sort() : []);

/** The payloads of one endpoint, newest change first. A file that does not load is reported and skipped, never silently. */
export function readPayloads(root: string, collection: string, endpoint: string): { payloads: StoredPayload[]; problems: string[] } {
  const dir = payloadDir(root, collection, endpoint);
  const payloads: StoredPayload[] = [], problems: string[] = [];
  for (const n of yamlNames(dir)) {
    const label = `payloads/${collection}/${endpoint}/${n}`;
    try {
      // Parsed once per change of the file: see memofile.ts.
      const r = memoFile(join(dir, n), (text): { payload?: StoredPayload; problems: string[] } => {
        if (text.length > MAX_PAYLOAD_BYTES) return { problems: [`${label}: over ${MAX_PAYLOAD_BYTES / 1024} KB, not read`] };
        const data = parse(text) as Payload;
        const errs = validate("payload", data);
        if (errs.length) return { problems: errs.map((e) => `${label}: ${e}`) };
        if (`${data.id}.yaml` !== n) return { problems: [`${label}: id "${data.id}" does not match the file name`] };
        return { payload: { ...data, hash: hashOf(text) }, problems: [] };
      });
      problems.push(...r.problems);
      if (r.payload) payloads.push(r.payload);
    } catch (e) { problems.push(`${label}: ${(e as Error).message}`); }
  }
  payloads.sort((a, b) => b.updated_at.localeCompare(a.updated_at) || (a.name ?? "").localeCompare(b.name ?? "") || (a.number ?? 0) - (b.number ?? 0));
  return { payloads, problems };
}

/** The payload marked as the endpoint's example. Two marks come from hand edits or from two machines before a merge: the newest wins. */
export function examplePayload(root: string, collection: string, endpoint: string): StoredPayload | undefined {
  return readPayloads(root, collection, endpoint).payloads.find((p) => p.example);
}

/** How many payload files each "collection/endpoint" has. Counts files only: nothing is parsed. */
export function payloadCounts(root: string): Record<string, number> {
  const out: Record<string, number> = {};
  const top = join(root, "payloads");
  if (!existsSync(top)) return out;
  for (const c of readdirSync(top, { withFileTypes: true })) {
    if (!c.isDirectory() || !COLLECTION_NAME.test(c.name)) continue;
    for (const e of readdirSync(join(top, c.name), { withFileTypes: true })) {
      if (!e.isDirectory() || !ENDPOINT_ID.test(e.name)) continue;
      const n = yamlNames(join(top, c.name, e.name)).length;
      if (n) out[`${c.name}/${e.name}`] = n;
    }
  }
  return out;
}

/**
 * How many chips the Payloads tab draws for an endpoint: saved payloads, history entries and the file's examples. A history entry a
 * saved payload matches is that payload, so it has no chip of its own.
 * The page asks every few seconds, so the answer is kept until a file behind it changes (or the day does, as entries age out).
 */
export function chipCount(root: string, collection: string, endpoint: string, o: { examples: number; form: boolean; keepDays: number }): number {
  const dir = payloadDir(root, collection, endpoint);
  const stamp = (f: string) => { try { const s = statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return ""; } };
  const names = yamlNames(dir);
  const log = stamp(join(historyDir(root, collection, endpoint), "runs.jsonl"));
  if (!names.length && !log) return o.examples;
  const key = [o.examples, o.form, o.keepDays, new Date().toISOString().slice(0, 10), log, stamp(historyDir(root, collection, endpoint)), ...names.map((n) => n + stamp(join(dir, n)))].join("|");
  const hit = counted.get(dir);
  if (hit?.key === key) return hit.n;
  const saved = names.length ? readPayloads(root, collection, endpoint).payloads : [];
  const taken = new Set(saved.map((p) => requestId(normalizeRequest(p.request, o.form))));
  const history = [...runCounts(root, collection, endpoint, o.keepDays).keys()].filter((id) => !taken.has(id)).length;
  const n = saved.length + history + o.examples;
  counted.set(dir, { key, n });
  return n;
}
const counted = new Map<string, { key: string; n: number }>();

/** Everything deleted (endpoints, payloads, history, feedback) stays in .trash this long, at most. */
export const TRASH_DAYS = 30;
// Two shapes of stamp: a date in the name (endpoints, payloads, history), or milliseconds since 1970 (deleted feedback).
const MILLIS = /\.(\d{13})\.md$/;
const STAMPED = /\.(\d{4}-\d\d-\d\dT)(\d\d)-(\d\d)-(\d\d)-(\d{3}Z)(\.yaml)?$/;
function trashedAt(name: string): number | undefined {
  const ms = MILLIS.exec(name);
  if (ms) return Number(ms[1]);
  const m = STAMPED.exec(name);
  return m ? Date.parse(`${m[1]}${m[2]}:${m[3]}:${m[4]}.${m[5]}`) : undefined;
}

/**
 * Deletes what has been in .trash for TRASH_DAYS, and inside trashed history whatever the keeping time or the caps drop sooner.
 * Only names this tool stamped when it put them there: anything else somebody keeps in .trash is left alone.
 */
function cleanTrash(root: string, keepDays: number, now = Date.now()): void {
  const top = join(root, ".trash");
  if (!existsSync(top)) return;
  const dirs = (d: string) => (existsSync(d) ? readdirSync(d, { withFileTypes: true }) : []);
  const old = (name: string) => { const at = trashedAt(name); return at !== undefined && now - at >= TRASH_DAYS * 86_400_000; };
  // Endpoint and payload files carry their stamp in the name, at any depth (a deleted folder keeps its layout). Folders left empty go too.
  const sweep = (d: string) => {
    for (const e of dirs(d)) {
      const p = join(d, e.name);
      if (e.isDirectory()) { sweep(p); if (!readdirSync(p).length) rmdirSync(p); }
      else if ((e.name.endsWith(".yaml") || MILLIS.test(e.name)) && old(e.name)) rmSync(p, { force: true });
    }
  };
  for (const c of dirs(top)) {
    if (!c.isDirectory()) continue;
    for (const e of dirs(join(top, c.name, "history"))) {
      if (!e.isDirectory() || trashedAt(e.name) === undefined) continue;
      const dir = join(top, c.name, "history", e.name);
      if (old(e.name)) { rmSync(dir, { recursive: true, force: true }); continue; }
      prune(dir, keepDays);
      if (!readdirSync(dir).some((n) => n.endsWith(".json"))) rmSync(dir, { recursive: true, force: true });
    }
    const payloads = join(top, c.name, "payloads");
    for (const e of dirs(payloads)) if (e.isDirectory() && old(e.name)) rmSync(join(payloads, e.name), { recursive: true, force: true });
    sweep(join(top, c.name));
  }
}

/** Everything that expires. */
export function cleanUp(root: string, keepDays: number): void {
  pruneAllHistory(root, keepDays);
  cleanTrash(root, keepDays);
}

/** Everything that does not load, across the workspace, for `apistack info`. */
export function payloadProblems(root: string): string[] {
  return [...Object.keys(payloadCounts(root)).flatMap((k) => { const [c, e] = k.split("/"); return readPayloads(root, c, e).problems; }),
    ...[...duplicateNumbers(root)].map(([n, files]) => `#${n} is held by ${files.length} payloads: ${files.map((f) => relative(root, f).split(sep).join("/")).join(", ")}. Renumber the newer one in Payloads.`)];
}

/** How a payload is named wherever it is shown: its number, then the name if it has one. */
export const payloadLabel = (p: { number?: unknown; name?: unknown; id?: unknown }): string => {
  const name = typeof p.name === "string" ? p.name.trim() : "";
  return typeof p.number === "number" ? (name ? `#${p.number} ${name}` : `#${p.number}`) : name || String(p.id ?? "");
};

export const trashStamp = () => new Date().toISOString().replace(/[:.]/g, "-");

/** Moves the payloads of a deleted endpoint to .trash, so they can be put back by hand like the endpoint itself. */
export function trashPayloads(root: string, collection: string, endpoint: string): number {
  const dir = payloadDir(root, collection, endpoint);
  const history = historyDir(root, collection, endpoint);
  if (existsSync(history)) {
    const to = join(root, ".trash", collection, "history");
    ensureGitignore(root);
    mkdirSync(to, { recursive: true });
    renameSync(history, join(to, `${basename(history)}.${trashStamp()}`));
    try { rmdirSync(join(root, "history", collection)); } catch { /* other endpoints still have theirs */ }
  }
  if (!existsSync(dir)) return 0;
  const n = yamlNames(dir).length;
  const trash = join(root, ".trash", collection, "payloads");
  mkdirSync(trash, { recursive: true });
  renameSync(dir, join(trash, `${basename(dir)}.${trashStamp()}`));
  try { rmdirSync(join(root, "payloads", collection)); } catch { /* other endpoints still have theirs */ }
  return n;
}

/** Keeps the payloads with a collection that is renamed. Returns how many files moved. */
export function renameCollectionPayloads(root: string, from: string, to: string): number {
  if (!COLLECTION_NAME.test(from) || !COLLECTION_NAME.test(to)) throw new Error("Invalid collection name");
  const history = join(root, "history", from);
  if (existsSync(history)) renameSync(history, join(root, "history", to));
  const dir = join(root, "payloads", from);
  if (!existsSync(dir)) return 0;
  const n = Object.entries(payloadCounts(root)).filter(([k]) => k.startsWith(from + "/")).reduce((s, [, v]) => s + v, 0);
  renameSync(dir, join(root, "payloads", to));
  return n;
}
