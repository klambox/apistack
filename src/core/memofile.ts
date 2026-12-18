import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { deepFreeze, RACY_MS } from "./filecache.js";

/**
 * A file that is read and parsed again only when it changed. Payload and history files are read on every list, and a large one costs
 * tens of milliseconds to parse: with hundreds of them the server, which does one thing at a time, kept every other request waiting.
 *
 * Same signature as the workspace file cache (mtime, size, ctime) and the same racy window: a file stamped within RACY_MS of the last
 * look is read again and compared by hash. Values are frozen, because many callers share one copy. Memory is capped; the oldest go first.
 */
interface Entry { sig: string; seenAt: number; hash: string; bytes: number; value: unknown }
const cache = new Map<string, Entry>();
let held = 0;
export const MEMO_BYTES = 96 * 1024 * 1024;

const drop = (file: string) => { const e = cache.get(file); if (e) { held -= e.bytes; cache.delete(file); } };

export function memoFile<T>(file: string, make: (text: string) => T): T {
  let st;
  try { st = statSync(file); } catch (e) { drop(file); throw e; }
  const sig = `${st.mtimeMs}:${st.size}:${st.ctimeMs}`, now = Date.now(), hit = cache.get(file);
  if (hit && hit.sig === sig && hit.seenAt - st.mtimeMs >= RACY_MS) return hit.value as T;
  const text = readFileSync(file, "utf8");
  const hash = createHash("sha1").update(text).digest("hex");
  if (hit && hit.hash === hash) { hit.sig = sig; hit.seenAt = now; return hit.value as T; }
  const value = deepFreeze(make(text));
  drop(file);
  cache.set(file, { sig, seenAt: now, hash, bytes: text.length * 2, value });
  held += text.length * 2;
  for (const [k] of cache) { if (held <= MEMO_BYTES) break; drop(k); }
  return value;
}

export function clearMemoFiles(): void { cache.clear(); held = 0; }
