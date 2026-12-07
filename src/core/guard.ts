import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  // On Windows, relative() across drives returns an absolute path, which means "not inside".
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * A workspace holds user data. It must never sit inside the engine repo,
 * otherwise a careless commit would publish it.
 * The bundled sample under samples/ is the one allowed exception.
 */
export function assertWorkspaceOutsideRepo(workspace: string, engineRoot: string): void {
  const ws = real(workspace);
  const root = real(engineRoot);
  if (!isInside(ws, root)) return;
  if (isInside(ws, resolve(root, "samples"))) return;
  throw new Error(`Workspace ${ws} is inside the engine repository. Choose a folder outside it.`);
}
