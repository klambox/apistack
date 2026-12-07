import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { sep } from "node:path";
import { parse } from "yaml";
import { validate, type SchemaName } from "./schemas.js";

/** What one load did, so tests and `apistack info --timing` can count work instead of timing it. */
export interface LoadStats {
  ms: number;
  /** Files looked at (one stat each). */
  files: number;
  /** Files read and parsed (new or changed). */
  parsed: number;
  /** Files read again only to compare a hash, because they changed very recently (see RACY_MS). */
  reread: number;
  /** Endpoints whose $refs were resolved again. */
  resolved: number;
  /** Bytes of the endpoint files. */
  endpointBytes: number;
}

export const emptyStats = (): LoadStats => ({ ms: 0, files: 0, parsed: 0, reread: 0, resolved: 0, endpointBytes: 0 });
let current: LoadStats = emptyStats();
export let lastLoadStats: LoadStats = emptyStats();
export const seenFiles = new Set<string>();
export const beginLoad = (): LoadStats => { seenFiles.clear(); return (current = emptyStats()); };
export const endLoad = (ms: number): void => { current.ms = ms; lastLoadStats = current; };
export const stats = (): LoadStats => current;

/**
 * A file stamped this close to the moment we looked at it may still be written to inside the same timestamp tick (two saves in one millisecond),
 * and some file systems (FAT, exFAT) only keep mtime to 2 s. So within this window a matching stat is not trusted: the file is read again and its
 * hash compared. Past the window the stat alone is enough.
 */
export const RACY_MS = 3000;

export interface Cached<T = unknown> {
  /** Parsed, validated and deep-frozen. Undefined when the file is broken. */
  data: T | undefined;
  /** Why it is broken, without the file label. Empty when fine. */
  errs: string[];
  /** Bytes on disk. */
  size: number;
  /** Changes whenever the content changes, and only then. */
  gen: number;
}

interface Entry { sig: string; seenAt: number; hash: string; result: Cached }
const cache = new Map<string, Entry>();
let genCounter = 0;

export function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k]);
    Object.freeze(v);
  }
  return v;
}

export type Kind = SchemaName | "json";

function parseText(text: string, kind: Kind, fix?: (d: any) => void): { data?: unknown; errs: string[] } {
  let data: unknown;
  try {
    data = kind === "json" ? JSON.parse(text) : parse(text);
  } catch (e) {
    const msg = (e as Error).message.split("\n")[0];
    return { errs: [kind === "json" ? `cannot parse JSON (${msg})` : `cannot parse YAML (${msg})`] };
  }
  if (kind !== "json") {
    const errs = validate(kind, data);
    if (errs.length) return { errs };
  }
  fix?.(data);
  return { data: deepFreeze(data), errs: [] };
}

/**
 * Read, parse and validate a file, or hand back the result from last time.
 * The signature is mtime + size + ctime (ctime catches tools that put the old mtime back). A hand edit that keeps size and mtime is only caught
 * by the racy-window hash check, which is the best a stat-only cache can do.
 */
export function cachedRead<T = unknown>(file: string, kind: Kind, fix?: (d: any) => void): Cached<T> {
  const s = stats();
  s.files++;
  seenFiles.add(file);
  const key = file + "|" + kind;
  let st;
  try { st = statSync(file); } catch (e) {
    cache.delete(key);
    return { data: undefined, errs: [`cannot read (${(e as Error).message.split("\n")[0]})`], size: 0, gen: 0 };
  }
  const sig = `${st.mtimeMs}:${st.size}:${st.ctimeMs}`;
  const hit = cache.get(key);
  const now = Date.now();
  if (hit && hit.sig === sig) {
    if (hit.seenAt - st.mtimeMs >= RACY_MS) return hit.result as Cached<T>;
    // Racy: read it again, and parse only if the bytes differ.
    const text = readFileSync(file, "utf8");
    s.reread++;
    const hash = createHash("sha1").update(text).digest("hex");
    if (hash === hit.hash) { hit.seenAt = now; return hit.result as Cached<T>; }
    return store(key, sig, now, text, hash, st.size, kind, fix) as Cached<T>;
  }
  const text = readFileSync(file, "utf8");
  const hash = createHash("sha1").update(text).digest("hex");
  if (hit && hit.hash === hash) {   // touched but the same bytes: keep the parsed copy and its generation
    hit.sig = sig; hit.seenAt = now; s.reread++;
    return hit.result as Cached<T>;
  }
  return store(key, sig, now, text, hash, st.size, kind, fix) as Cached<T>;
}

function store(key: string, sig: string, seenAt: number, text: string, hash: string, size: number, kind: Kind, fix?: (d: any) => void): Cached {
  stats().parsed++;
  const r = parseText(text, kind, fix);
  const result: Cached = { data: r.data, errs: r.errs, size, gen: ++genCounter };
  cache.set(key, { sig, seenAt, hash, result });
  return result;
}

/** Forget cached files under a root that this load did not touch, so deleted and renamed files do not pile up. */
export function sweep(root: string): void {
  const seen = seenFiles;
  for (const k of cache.keys()) {
    const file = k.slice(0, k.lastIndexOf("|"));
    if (file.startsWith(root + sep) && !seen.has(file)) cache.delete(k);
  }
}

export function clearFileCache(): void { cache.clear(); }
