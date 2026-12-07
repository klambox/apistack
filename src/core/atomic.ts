import { accessSync, constants, existsSync, renameSync, rmSync, statSync, writeFileSync, type WriteFileOptions } from "node:fs";

/**
 * Writes a file so that a reader (the other side of the human/agent pair, or the next start after a crash) sees the old text or the new
 * text, never half of one: write beside it, then rename over it. Same arguments as writeFileSync.
 *
 * A file someone made read-only stays protected: a rename would happily replace it, so that is checked first. An existing file keeps its
 * permissions unless the caller names a mode (private files are 0600 on every write). On Windows a rename can fail while a scanner or editor holds the target; it is retried, then written in place.
 */
export function writeAtomic(path: string, data: string | Uint8Array, options: WriteFileOptions = "utf8"): void {
  let mode: number | undefined;
  if (existsSync(path)) { accessSync(path, constants.W_OK); mode = statSync(path).mode & 0o777; }
  const base = typeof options === "string" ? { encoding: options } : { ...(options ?? {}) };
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;   // never ends in .yaml or .json, so no loader picks it up
  try {
    writeFileSync(tmp, data, { ...(mode !== undefined ? { mode } : {}), ...base });
    for (let tries = 0; ; tries++) {
      try { renameSync(tmp, path); return; } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (process.platform !== "win32" || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw e;
        if (tries >= 4) { writeFileSync(path, data, base); return; }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      }
    }
  } finally { rmSync(tmp, { force: true }); }
}
