import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configDir, loadSettings } from "./config.js";
import { workspaceFile } from "./workspace-key.js";
import { jsonPath } from "./jsonpath.js";
import { writeAtomic } from "./atomic.js";

/**
 * Watched parameters: addresses the human wants to keep an eye on (a path in a request or in a response, for one endpoint in one environment),
 * each with the last value seen. They live in ONE per-user file per workspace, outside the workspace, so the agent cannot plant entries and a
 * code update cannot lose them. Values come from runs the human made from the page, whose input and response were already redacted by the
 * run itself; the file never holds a credential header. Everything the page sends is validated here, nothing is trusted.
 */
export interface WatchItem {
  id: string;
  collection: string; endpoint: string; env: string;
  /** What the path is read from. Only a response body can be watched: what a person typed in a payload is not kept (it could be anything, a secret included). */
  root: "response";
  /** JSONPath in the dialect of core/jsonpath.ts, so a watch can later become a flow variable: $.body.id, $.path_params.orderId, $.body.lines[0].sku. */
  path: string;
  pinned: boolean;
  value?: unknown;
  /** The stored value was too large and is only a preview. A preview is never applied. */
  truncated?: boolean;
  at?: string; status?: number; run?: string;
  /** Why the shown value may be out of date: the last run failed, or the path was missing from it. */
  note?: string;
}
interface File { version: 1; items: WatchItem[] }

export const MAX_ITEMS = 200;
export const MAX_VALUE_CHARS = 4096;
const NAME = /^[A-Za-z0-9._:-]{1,120}$/;

const file = (workspace: string) => workspaceFile(configDir(), "watch", workspace, ".json", () => loadSettings().recent_workspaces);
export const idOf = (w: Pick<WatchItem, "collection" | "endpoint" | "env" | "root" | "path">) =>
  createHash("sha256").update([w.collection, w.endpoint, w.env, w.root, w.path].join("\n")).digest("hex").slice(0, 12);

/** Only response paths, and they start at body. Anything else (a request, headers above all) is refused. */
export function checkAddress(root: unknown, path: unknown): string | undefined {
  if (root !== "response") return "only a response can be watched";
  if (typeof path !== "string" || path.length > 300) return "path must be a JSONPath string";
  if (!/^\$\.body(?=$|[.\[])/.test(path)) return "a response path starts with $.body";
  try { jsonPath({}, path); } catch (e) { return (e as Error).message; }
  return undefined;
}

const keep = (v: unknown): { value: unknown; truncated?: true } => {
  const s = JSON.stringify(v);
  if (s === undefined) return { value: undefined };
  return s.length > MAX_VALUE_CHARS ? { value: s.slice(0, 200) + "…", truncated: true } : { value: v };
};

function clean(raw: unknown): WatchItem | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  for (const k of ["collection", "endpoint", "env"]) if (typeof r[k] !== "string" || !NAME.test(r[k] as string)) return undefined;
  if (checkAddress(r.root, r.path)) return undefined;
  const item: WatchItem = { id: "", collection: r.collection as string, endpoint: r.endpoint as string, env: r.env as string, root: "response", path: r.path as string, pinned: r.pinned === true };
  item.id = idOf(item);
  if ("value" in r) { const k = keep(r.value); if (k.value !== undefined) { item.value = k.value; if (k.truncated || r.truncated === true) item.truncated = true; } }
  if (typeof r.at === "string") item.at = r.at.slice(0, 40);
  if (typeof r.status === "number" && Number.isFinite(r.status)) item.status = r.status;
  if (typeof r.run === "string" && NAME.test(r.run)) item.run = r.run;
  if (typeof r.note === "string") item.note = r.note.slice(0, 160);
  return item;
}

export function listWatches(workspace: string): WatchItem[] {
  try {
    const raw = JSON.parse(readFileSync(file(workspace), "utf8")) as Partial<File>;
    return (Array.isArray(raw.items) ? raw.items : []).map(clean).filter((x): x is WatchItem => !!x).slice(0, MAX_ITEMS);
  } catch { return []; }   // missing or corrupt: nothing is watched
}

function save(workspace: string, items: WatchItem[]): void {
  try {
    const f = file(workspace);
    mkdirSync(join(configDir(), "watch"), { recursive: true });
    writeAtomic(f, JSON.stringify({ version: 1, items } satisfies File, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  } catch { /* read-only home: watches are a convenience */ }
}

/** Adds a watch (or returns the existing one for the same address). `seed` is the newest human run's data, so the value is there at once. */
export function addWatch(workspace: string, raw: { collection: unknown; endpoint: unknown; env: unknown; root: unknown; path: unknown }, seed?: { input?: unknown; body?: unknown; status: number; at: string; run: string }): WatchItem {
  const bad = checkAddress(raw.root, raw.path);
  if (bad) throw new Error(bad);
  const item = clean({ ...raw, pinned: false });
  if (!item) throw new Error("collection, endpoint and env must be plain names");
  const items = listWatches(workspace);
  const have = items.find((x) => x.id === item.id);
  if (have) return have;
  if (items.length >= MAX_ITEMS) throw new Error(`At most ${MAX_ITEMS} parameters can be watched. Remove some first.`);
  if (seed) applyRun(item, seed);
  items.push(item);
  save(workspace, items);
  return item;
}

export function setPinned(workspace: string, id: string, pinned: boolean): WatchItem | undefined {
  const items = listWatches(workspace);
  const it = items.find((x) => x.id === id);
  if (!it) return undefined;
  it.pinned = pinned === true;
  save(workspace, items);
  return it;
}
export function removeWatch(workspace: string, id: string): boolean {
  const items = listWatches(workspace), rest = items.filter((x) => x.id !== id);
  if (rest.length === items.length) return false;
  save(workspace, rest);
  return true;
}
export function clearWatches(workspace: string): number {
  const n = listWatches(workspace).length;
  save(workspace, []);
  return n;
}

/** Updates one watch from one run. A failed run or a missing path keeps the last good value and says why. */
function applyRun(it: WatchItem, run: { input?: unknown; body?: unknown; status: number; at: string; run: string; bodyTruncated?: boolean }): void {
  const had = it.value !== undefined;
  if (run.status >= 400) { it.note = `last run failed (${run.status})${had ? ", showing the last good value" : ""}`; return; }
  let v: unknown;
  try { v = jsonPath({ body: run.body }, it.path); } catch { v = undefined; }
  if (v === undefined && run.bodyTruncated) { it.note = had ? "response too large to read, showing the last good value" : "response too large to read"; return; }
  if (v === undefined) { it.note = had ? "not in the last run, showing the last good value" : "not in the last run"; return; }
  const k = keep(v);
  it.value = k.value; if (k.truncated) it.truncated = true; else delete it.truncated;
  it.at = run.at; it.status = run.status; it.run = run.run; delete it.note;
}

/** Called after a run the human made from the page. Agent runs do not call this. */
export function recordRun(workspace: string, run: { collection: string; endpoint: string; env: string; input?: unknown; body?: unknown; status: number; at: string; id: string; truncated?: boolean }): void {
  const items = listWatches(workspace);
  let touched = false;
  for (const it of items) {
    if (it.collection !== run.collection || it.endpoint !== run.endpoint || it.env !== run.env) continue;
    applyRun(it, { input: run.input, body: run.body, status: run.status, at: run.at, run: run.id, bodyTruncated: run.truncated });
    touched = true;
  }
  if (touched) save(workspace, items);
}

/** After a collection is renamed: its watches follow (the id is a hash that includes the collection, so it is made again). Returns how many moved. */
export function renameCollectionInWatches(workspace: string, from: string, to: string): number {
  const items = listWatches(workspace);
  let n = 0;
  const next = items.map((w) => { if (w.collection !== from) return w; n++; const m = { ...w, collection: to }; return { ...m, id: idOf(m) }; });
  if (n) save(workspace, next);
  return n;
}
