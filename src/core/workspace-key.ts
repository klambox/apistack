import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * One folder, one key. Windows accepts any casing of a path, so keying per-user files on the string as typed made watches and
 * variables seem to disappear when the same workspace was opened with different casing. There, the casing on disk wins.
 * Only the casing is taken from disk: a junction or mapped drive keeps the path that was typed, so its key does not move.
 * Elsewhere the resolved path is used as it is, which keeps existing keys and ports unchanged.
 */
export function canonicalWorkspace(workspace: string): string {
  const p = resolve(workspace);
  if (process.platform !== "win32") return p;
  const typed = p.replace(/^[a-z]:/, (d) => d.toUpperCase());
  try {
    const onDisk = realpathSync.native(p);
    return onDisk.toLowerCase() === p.toLowerCase() ? onDisk : typed;
  } catch {
    return typed;
  }
}

const hashOf = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
export const workspaceHash = (workspace: string) => hashOf(canonicalWorkspace(workspace));

/**
 * A per-user file belonging to one workspace. A file written under an earlier spelling of the same folder is moved to the
 * current name the first time it is needed. `known` lists other spellings seen before (the recent workspaces). It never
 * overwrites: when the current file exists, older ones are left where they are.
 */
export function workspaceFile(configDir: string, folder: string, workspace: string, ext: string, known: () => string[] = () => []): string {
  const dir = join(configDir, folder);
  const current = join(dir, workspaceHash(workspace) + ext);
  if (process.platform !== "win32" || existsSync(current)) return current;
  const mine = canonicalWorkspace(workspace).toLowerCase();
  const spellings = [resolve(workspace), ...known().filter((k) => canonicalWorkspace(k).toLowerCase() === mine).map((k) => resolve(k))];
  for (const s of spellings) {
    const old = join(dir, hashOf(s) + ext);
    if (old === current || !existsSync(old)) continue;
    try { mkdirSync(dir, { recursive: true }); renameSync(old, current); return current; } catch { return old; }   // locked: keep reading it where it is
  }
  return current;
}
