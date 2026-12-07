import { readFileSync } from "node:fs";
import { join } from "node:path";

export const discoveryFile = (workspace: string) => join(workspace, ".apistack-server.json");

/** Whether a process is running. A permission error means it is, owned by someone else. */
export function pidAlive(pid: unknown): boolean {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

/**
 * The server this workspace's discovery file points at, or null when there is no file, it is unreadable, or the process that wrote it is gone
 * (a server ended with taskkill /F, a crash or a power cut leaves the file behind). A client never trusts a stale one.
 */
export function readDiscovery(workspace: string): { url: string; pid: number; stale: boolean } | null {
  try {
    const d = JSON.parse(readFileSync(discoveryFile(workspace), "utf8")) as { url?: unknown; pid?: unknown };
    if (typeof d.url !== "string") return null;
    return { url: d.url, pid: typeof d.pid === "number" ? d.pid : 0, stale: !pidAlive(d.pid) };
  } catch { return null; }
}
