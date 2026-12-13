import { closeSync, existsSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { writeAtomic } from "./atomic.js";
import { ignoreLines, readNumbers, writeNumbers } from "./history.js";
import { validate } from "./schemas.js";

/**
 * The one place that gives out numbers in a workspace: `#1`, `#2`, ... shared by everything that is numbered, never given twice.
 * Nothing else writes a `number`. A lock file keeps two processes from taking the same one. Two machines working apart can still
 * number the same before a merge: that is found afterwards (`duplicateNumbers`) and fixed by a person.
 *
 * The files are the truth: the next number is above every number any payload or history entry holds, in the trash too. The counter
 * beside them only remembers numbers whose files are gone, so it stays out of git (a committed counter would conflict on every
 * parallel save).
 *
 * A history entry's number is local, like history itself. A saved payload that arrives from another machine with the same number
 * keeps it, and the entry is given a new one.
 */
export const COUNTER_FILE = ".apistack-seq";
export const LOCK_FILE = ".apistack-seq.lock";
const STALE_MS = 30_000;

/** The counter and its lock belong to this machine. History has its own lines, added (and announced) when it starts. */
const ignoreOwn = (root: string) => ignoreLines(root, "the number counter of this machine and its lock", [COUNTER_FILE, `${LOCK_FILE}*`]);
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** True when the lock was left by a process that is gone: dead on this machine, or too old to be anyone's. */
function stale(lock: string): boolean {
  try {
    const age = Date.now() - statSync(lock).mtimeMs;
    const [pid, host] = readFileSync(lock, "utf8").split("\n");
    if (age > STALE_MS) return true;
    if (host !== hostname() || !Number(pid)) return false;
    try { process.kill(Number(pid), 0); return false; } catch (e) { return (e as NodeJS.ErrnoException).code === "ESRCH"; }
  } catch { return false; }   // gone meanwhile: the next try takes it
}

/** Runs `work` while nobody else in this workspace is numbering. Stays synchronous, like the saves that use it. */
export function withSequenceLock<T>(root: string, work: () => T, waitMs = 5000): T {
  const lock = join(root, LOCK_FILE);
  const mine = `${process.pid}\n${hostname()}\n${Date.now()}-${Math.random().toString(36).slice(2)}\n`;
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      try { writeSync(fd, mine); } finally { closeSync(fd); }
      break;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "EPERM") throw e;   // EPERM: Windows, while the file is being removed
      // Renaming is how a dead lock is broken: only one of two waiting processes can win it.
      if (stale(lock)) { try { const aside = `${lock}.${process.pid}`; renameSync(lock, aside); rmSync(aside, { force: true }); } catch { /* another one broke it */ } continue; }
      if (Date.now() > until) throw new Error(`Another apistack process is numbering payloads in this workspace (${LOCK_FILE}). Try again; if none is running, delete that file.`);
      pause(10 + Math.random() * 20);
    }
  }
  try { return work(); }
  finally { try { if (readFileSync(lock, "utf8") === mine) rmSync(lock, { force: true }); } catch { /* taken over as stale */ } }
}

const subdirs = (d: string) => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(d, e.name)) : []);
const yamlFiles = (d: string): string[] => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? yamlFiles(join(d, e.name)) : e.name.endsWith(".yaml") ? [join(d, e.name)] : [])) : []);
const liveFiles = (root: string) => yamlFiles(join(root, "payloads"));
const trashedFiles = (root: string) => subdirs(join(root, ".trash")).flatMap((c) => yamlFiles(join(c, "payloads")));

// Only the top-level key starts a line: a `number` inside a request is indented.
const NUMBER = /^number: (\d+)[ \t]*\r?$/m;
const known = new Map<string, { stamp: string; number?: number }>();
export function numberIn(file: string): number | undefined {
  let stamp: string;
  try { const s = statSync(file); stamp = `${s.mtimeMs}:${s.size}`; } catch { return undefined; }
  const hit = known.get(file);
  if (hit?.stamp === stamp) return hit.number;
  const m = NUMBER.exec(readFileSync(file, "utf8"));
  const number = m ? Number(m[1]) : undefined;
  known.set(file, { stamp, number });
  return number;
}

/** A payload file that loads and has no number yet. A file that does not load is left as it is and reported elsewhere. */
function unnumbered(file: string): { file: string; created: string; id: string } | undefined {
  if (numberIn(file) !== undefined) return undefined;
  try {
    const data = parse(readFileSync(file, "utf8")) as { id?: string; created_at?: string };
    if (validate("payload", data).length || !file.endsWith(`${data.id}.yaml`) || !/^id:.*$/m.test(readFileSync(file, "utf8"))) return undefined;
    return { file, created: String(data.created_at), id: String(data.id) };
  } catch { return undefined; }
}

/** Writes one line into the file and keeps its time: numbering is not a change anyone made to the payload. */
function stamp(file: string, number: number) {
  const { atime, mtime } = statSync(file);
  const text = readFileSync(file, "utf8");
  writeAtomic(file, NUMBER.test(text) ? text.replace(NUMBER, `number: ${number}`) : text.replace(/^(id:.*?)(\r?\n)/m, `$1$2number: ${number}$2`), "utf8");
  utimesSync(file, atime, mtime);
}

/** Every number a history entry holds, in the trash too (.trash/<collection>/history/<endpoint>.<stamp>). */
function historyNumbers(root: string): number[] {
  const dirs = [...subdirs(join(root, "history")).flatMap(subdirs), ...subdirs(join(root, ".trash")).flatMap((c) => subdirs(join(c, "history")))];
  return dirs.flatMap((d) => Object.values(readNumbers(d)));
}

/** The numbers saved payloads hold now. A history entry never shares one of these. */
export const heldByPayloads = (root: string): Set<number> => new Set(liveFiles(root).flatMap((f) => numberIn(f) ?? []));

const highest = (root: string) => {
  let top = 0;
  try { top = Number(readFileSync(join(root, COUNTER_FILE), "utf8").trim()) || 0; } catch { /* none yet */ }
  for (const f of [...liveFiles(root), ...trashedFiles(root)]) top = Math.max(top, numberIn(f) ?? 0);
  for (const n of historyNumbers(root)) top = Math.max(top, n);
  return top;
};

/** Call only inside the lock. Files without a number (older ones, or written by hand) are numbered oldest first. */
function fill(root: string): { top: number; numbered: number } {
  const waiting = liveFiles(root).flatMap((f) => unnumbered(f) ?? [])
    .sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id) || a.file.localeCompare(b.file));
  let top = highest(root);
  for (const w of waiting) stamp(w.file, ++top);
  return { top, numbered: waiting.length };
}

const remember = (root: string, top: number) => writeAtomic(join(root, COUNTER_FILE), `${top}\n`, "utf8");

/** Numbers whatever has none. Cheap when nothing does, and takes the lock only otherwise. Returns how many were numbered. */
export function numberPayloads(root: string): number {
  if (!liveFiles(root).some((f) => unnumbered(f))) return 0;
  ignoreOwn(root);
  return withSequenceLock(root, () => { const { top, numbered } = fill(root); if (numbered) remember(root, top); return numbered; });
}

/** `count` numbers nobody else has or will get. What is not used is simply skipped. */
export function takeNumbers(root: string, count = 1): number[] {
  ignoreOwn(root);
  return withSequenceLock(root, () => {
    const { top } = fill(root);
    remember(root, top + count);
    return Array.from({ length: count }, (_, i) => top + 1 + i);
  });
}

/** Numbers the history entries listed, oldest first: those with none, and those whose number a saved payload holds. */
export function numberHistory(root: string, entries: { dir: string; hash: string; first: string }[]): number {
  ignoreOwn(root);
  return withSequenceLock(root, () => {
    let { top } = fill(root);
    const held = heldByPayloads(root), maps = new Map<string, Record<string, number>>();
    let count = 0;
    for (const e of [...entries].sort((a, b) => a.first.localeCompare(b.first) || a.hash.localeCompare(b.hash))) {
      const map = maps.get(e.dir) ?? maps.set(e.dir, readNumbers(e.dir)).get(e.dir)!;
      if (map[e.hash] === undefined || held.has(map[e.hash])) { map[e.hash] = ++top; count++; }
    }
    if (count) { for (const [dir, map] of maps) writeNumbers(dir, map); remember(root, top); }
    return count;
  });
}

/**
 * Writes a new payload while the lock is held, so no other process can give its number away meanwhile. `prefer` is the number of the
 * history entry the payload is made from: it keeps that number unless a saved payload already has it.
 */
export function withNewNumber<T>(root: string, prefer: number | undefined, write: (number: number) => T): T {
  ignoreOwn(root);
  return withSequenceLock(root, () => {
    const { top } = fill(root);
    const number = prefer !== undefined && !heldByPayloads(root).has(prefer) ? prefer : top + 1;
    remember(root, Math.max(top, number));
    return write(number);
  });
}

/** Gives the payload in `file` a fresh number, for one that turned out to share its number. */
export function renumberFile(root: string, file: string): number {
  ignoreOwn(root);
  return withSequenceLock(root, () => {
    const n = fill(root).top + 1;
    remember(root, n);
    const text = readFileSync(file, "utf8");
    writeAtomic(file, text.replace(NUMBER, `number: ${n}`), "utf8");
    return n;
  });
}

/** Numbers held by more than one payload, each with its files, the one that keeps the number (the oldest) first. */
export function duplicateNumbers(root: string): Map<number, string[]> {
  const all = new Map<number, string[]>();
  for (const f of liveFiles(root)) { const n = numberIn(f); if (n !== undefined) all.set(n, [...(all.get(n) ?? []), f]); }
  const created = (f: string) => /^created_at: (.*)$/m.exec(readFileSync(f, "utf8"))?.[1] ?? "";
  return new Map([...all].filter(([, files]) => files.length > 1).map(([n, files]) => [n, files.sort((a, b) => created(a).localeCompare(created(b)) || a.localeCompare(b))]));
}
