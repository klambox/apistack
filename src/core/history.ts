import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "./atomic.js";
import { COLLECTION_NAME, ENDPOINT_ID, hashOf } from "./service/shared.js";

/**
 * What was sent. One file per distinct request of an endpoint (named by the hash of its content) and one line per run in runs.jsonl.
 * Stored exactly as sent: it may hold a password somebody typed, which is why history/ is kept out of git and never served to an AI client.
 * A login request is never recorded, and the login token is added after this point, so it is not in here.
 */
export interface Run { at: string; status: number; env: string; actor: "human" | "agent"; approval_id?: string }
export interface HistoryEntry { id: string; request: Record<string, unknown>; runs: Run[] }   // runs: newest first
/** What the latest run of a request answered: the masked copy, as in runs/. No headers (a cookie can be there) and never the exact text. */
export interface KeptResponse {
  at: string; env: string; status: number; ms: number; content_type?: string; body: unknown;
  truncated: boolean; size?: number; shown?: number; file?: { content_type: string; size: number; filename?: string };
}

export const DEFAULT_KEEP_DAYS = 90;           // 0 means never delete
export const MAX_ENTRIES = 300, MAX_LINES = 3000, MAX_ENTRY_BYTES = 256 * 1024;
export const HISTORY_ID = /^[a-f0-9]{16}$/;
const DAY = 86_400_000;

export function historyDir(root: string, collection: string, endpoint: string): string {
  if (!COLLECTION_NAME.test(collection)) throw new Error("Invalid collection name");
  if (!ENDPOINT_ID.test(endpoint)) throw new Error("Invalid endpoint id");
  return join(root, "history", collection, endpoint);
}

const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const blank = (v: unknown) => v === "" || v === null || v === undefined;

/**
 * The four parts of a request in one shape, so the same request made two ways is one entry: empty parts are dropped, as are the empty
 * query values the page does not send. In a form body every field travels as text, so 5 and "5" are the same there.
 */
export function normalizeRequest(input: unknown, form: boolean): Record<string, unknown> {
  const src = isObject(input) ? input : {};
  const out: Record<string, unknown> = {};
  for (const k of ["path_params", "query", "headers", "body"]) {
    let v = src[k];
    if (v === undefined) continue;
    if (isObject(v) && k === "query") v = Object.fromEntries(Object.entries(v).filter(([, x]) => !blank(x)));
    if (isObject(v) && k === "body" && form) v = Object.fromEntries(Object.entries(v).filter(([, x]) => !blank(x)).map(([n, x]) => [n, typeof x === "object" ? x : String(x)]));
    if (k !== "body" && isObject(v) && !Object.keys(v).length) continue;
    out[k] = v;
  }
  return sorted(out) as Record<string, unknown>;
}

export const requestId = (normalized: Record<string, unknown>) => hashOf(JSON.stringify(normalized)).slice(0, 16);

/**
 * The number of each entry (hash -> number), one file per endpoint. Only sequence.ts chooses numbers; this is where they are kept.
 * history/ never reaches git, so these mean something on this machine only.
 */
export const NUMBERS_FILE = "numbers.json";
export function readNumbers(dir: string): Record<string, number> {
  try {
    const data = JSON.parse(readFileSync(join(dir, NUMBERS_FILE), "utf8")) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(data).filter(([h, n]) => HISTORY_ID.test(h) && Number.isInteger(n))) as Record<string, number>;
  } catch { return {}; }
}
export function writeNumbers(dir: string, numbers: Record<string, number>): void {
  if (Object.keys(numbers).length) writeAtomic(join(dir, NUMBERS_FILE), JSON.stringify(numbers), "utf8");
  else rmSync(join(dir, NUMBERS_FILE), { force: true });
}
/** A removed entry leaves no trace: the hash of a request with a password in it could be used to guess the password. */
function forgetNumbers(dir: string, keep: (hash: string) => boolean) {
  const all = readNumbers(dir), kept = Object.fromEntries(Object.entries(all).filter(([h]) => keep(h)));
  if (Object.keys(kept).length !== Object.keys(all).length) writeNumbers(dir, kept);
}

function readLines(dir: string): (Run & { h: string })[] {
  const file = join(dir, "runs.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").flatMap((l) => {
    try { const r = JSON.parse(l) as Run & { h: string }; return HISTORY_ID.test(r.h) && r.at ? [r] : []; } catch { return []; }   // a torn line is skipped
  });
}

/** Lines still within the keeping time and the caps. An entry is as old as its last use, so one still in use keeps its recent runs. */
function keptLines(lines: (Run & { h: string })[], keepDays: number, now = Date.now()) {
  const cutoff = keepDays > 0 ? new Date(now - keepDays * DAY).toISOString() : "";
  const fresh = lines.filter((l) => l.at >= cutoff).slice(-MAX_LINES);
  const last = new Map<string, string>();
  for (const l of fresh) if (l.at >= (last.get(l.h) ?? "")) last.set(l.h, l.at);
  const keep = new Set([...last].sort((a, b) => b[1].localeCompare(a[1])).slice(0, MAX_ENTRIES).map(([h]) => h));
  return fresh.filter((l) => keep.has(l.h));
}

function writeLines(dir: string, lines: (Run & { h: string })[]) {
  writeAtomic(join(dir, "runs.jsonl"), lines.map((l) => JSON.stringify(l) + "\n").join(""), "utf8");
}

/** Drops what has aged out or is over the cap, and the request files nothing refers to any more. */
export function prune(dir: string, keepDays: number) {
  const lines = readLines(dir), kept = keptLines(lines, keepDays);
  if (kept.length !== lines.length) writeLines(dir, kept);
  const used = new Set(kept.flatMap((l) => [`${l.h}.json`, responseName(l.h)]));
  for (const n of readdirSync(dir)) if (n.endsWith(".json") && n !== NUMBERS_FILE && !used.has(n)) rmSync(join(dir, n), { force: true });
  const alive = new Set(kept.map((l) => l.h));
  forgetNumbers(dir, (hash) => alive.has(hash));
}

const responseName = (id: string) => `${id}.response.json`;

/** Kept beside the request it answered and replaced by every run of it, so there is only ever the latest. */
export function recordResponse(root: string, collection: string, endpoint: string, id: string, response: KeptResponse): void {
  const dir = historyDir(root, collection, endpoint);
  if (!HISTORY_ID.test(id) || !existsSync(join(dir, `${id}.json`))) return;
  writeAtomic(join(dir, responseName(id)), JSON.stringify({ schema_version: 1, ...response }, null, 2), "utf8");
}

/** A run that got no answer leaves none: an older one must not pass for the latest. */
export function dropResponse(root: string, collection: string, endpoint: string, id: string): void {
  if (HISTORY_ID.test(id)) rmSync(join(historyDir(root, collection, endpoint), responseName(id)), { force: true });
}

export function readResponse(root: string, collection: string, endpoint: string, id: string): KeptResponse | undefined {
  if (!HISTORY_ID.test(id)) throw new Error("Invalid history id");
  try { return JSON.parse(readFileSync(join(historyDir(root, collection, endpoint), responseName(id)), "utf8")) as KeptResponse; } catch { return undefined; }
}

/** The whole tree: an endpoint that never runs again must lose its old entries too. Run when the server starts and when the keeping time changes. */
export function pruneAllHistory(root: string, keepDays: number): void {
  const top = join(root, "history");
  if (!existsSync(top)) return;
  for (const c of readdirSync(top, { withFileTypes: true })) {
    if (!c.isDirectory() || !COLLECTION_NAME.test(c.name)) continue;
    for (const e of readdirSync(join(top, c.name), { withFileTypes: true })) {
      if (e.isDirectory() && ENDPOINT_ID.test(e.name)) prune(join(top, c.name, e.name), keepDays);
    }
  }
}

/** How many runs each entry has, from the log alone. */
export function runCounts(root: string, collection: string, endpoint: string, keepDays: number): Map<string, number> {
  const out = new Map<string, number>();
  const dir = historyDir(root, collection, endpoint);
  for (const l of keptLines(readLines(dir), keepDays)) out.set(l.h, (out.get(l.h) ?? 0) + 1);
  for (const h of [...out.keys()]) if (!existsSync(join(dir, `${h}.json`))) out.delete(h);
  return out;
}

/** When each entry was first sent: the order in which entries without a number get theirs. */
export function firstRuns(root: string, collection: string, endpoint: string, keepDays: number): Map<string, string> {
  const out = new Map<string, string>();
  const dir = historyDir(root, collection, endpoint);
  for (const l of keptLines(readLines(dir), keepDays)) if (!out.has(l.h) || l.at < out.get(l.h)!) out.set(l.h, l.at);
  for (const h of [...out.keys()]) if (!existsSync(join(dir, `${h}.json`))) out.delete(h);
  return out;
}

/** Records one run. Returns the entry id, or undefined when the request is too large to keep. */
export function recordRun(root: string, collection: string, endpoint: string, request: Record<string, unknown>, run: Run, keepDays: number): string | undefined {
  const text = JSON.stringify({ schema_version: 1, request }, null, 2);
  if (text.length > MAX_ENTRY_BYTES) return undefined;
  const dir = historyDir(root, collection, endpoint);
  mkdirSync(dir, { recursive: true });
  const h = requestId(request);
  if (!existsSync(join(dir, `${h}.json`))) writeAtomic(join(dir, `${h}.json`), text, "utf8");
  appendFileSync(join(dir, "runs.jsonl"), JSON.stringify({ h, ...run }) + "\n", "utf8");
  prune(dir, keepDays);
  return h;
}

/** The entries of one endpoint, most recently used first. What has aged out is not shown, whether or not it was removed yet. */
export function readHistory(root: string, collection: string, endpoint: string, keepDays: number): HistoryEntry[] {
  const dir = historyDir(root, collection, endpoint);
  const by = new Map<string, Run[]>();
  for (const { h, ...run } of keptLines(readLines(dir), keepDays)) (by.get(h) ?? by.set(h, []).get(h)!).push(run);
  const out: HistoryEntry[] = [];
  for (const [id, runs] of by) {
    try {
      const request = (JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8")) as { request: Record<string, unknown> }).request;
      out.push({ id, request, runs: runs.reverse() });   // the log is in the order the runs happened
    } catch { /* the request file is gone or unreadable: nothing to show for these lines */ }
  }
  return out.sort((a, b) => b.runs[0].at.localeCompare(a.runs[0].at));
}

/**
 * Like readHistory, without opening the request files: when each entry ran and nothing else. For the tree's index, which never uses
 * a request and would otherwise read every one of them (up to 256 KB each).
 */
export function readHistoryHeads(root: string, collection: string, endpoint: string, keepDays: number): { id: string; runs: Run[] }[] {
  const dir = historyDir(root, collection, endpoint);
  const by = new Map<string, Run[]>();
  for (const { h, ...run } of keptLines(readLines(dir), keepDays)) (by.get(h) ?? by.set(h, []).get(h)!).push(run);
  const out = [...by].filter(([id]) => existsSync(join(dir, `${id}.json`))).map(([id, runs]) => ({ id, runs: runs.reverse() }));
  return out.sort((a, b) => b.runs[0].at.localeCompare(a.runs[0].at));
}

/** Removes a request and every run of it, for good: this is how a password typed by mistake is taken out. */
export function deleteHistory(root: string, collection: string, endpoint: string, id: string): number {
  if (!HISTORY_ID.test(id)) throw new Error("Invalid history id");
  const dir = historyDir(root, collection, endpoint);
  const lines = readLines(dir), rest = lines.filter((l) => l.h !== id);
  if (rest.length === lines.length) throw new Error("That history entry no longer exists");
  writeLines(dir, rest);
  rmSync(join(dir, `${id}.json`), { force: true });
  rmSync(join(dir, responseName(id)), { force: true });
  forgetNumbers(dir, (hash) => hash !== id);
  return lines.length - rest.length;
}

/** Adds the lines .gitignore does not have yet, under a comment saying why. Returns true when it added any. */
export function ignoreLines(root: string, why: string, lines: string[]): boolean {
  const file = join(root, ".gitignore");
  const have = existsSync(file) ? readFileSync(file, "utf8") : "";
  const rows = new Set(have.split(/\r?\n/).map((l) => l.trim()));
  const missing = lines.filter((l) => !rows.has(l));
  if (!missing.length) return false;
  writeAtomic(file, `${have}${have && !have.endsWith("\n") ? "\n" : ""}# apistack: ${why}\n${missing.join("\n")}\n`, "utf8");
  return true;
}

/** history/ holds requests as they were sent, so it is kept out of git, in the trash too. Returns true when lines were added. */
export function ensureGitignore(root: string): boolean {
  return ignoreLines(root, "requests exactly as sent, which may hold passwords", ["history/", ".trash/*/history/"]);
}
