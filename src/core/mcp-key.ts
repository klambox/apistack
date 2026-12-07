import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./config.js";
import { writeAtomic } from "./atomic.js";
import { workspaceHash } from "./workspace-key.js";

/**
 * The key the MCP server uses to relay what the person answered in their client's dialog. It is made when a server starts, kept in memory there,
 * and written to a private file in the per-user config folder (never in the workspace, which may be synced or shared) for the MCP server that runs as the
 * same user. It authorises one thing: deciding an approval that was just asked for, bound to that request's hash.
 * It is not a defence against a program that can read this user's files: such a program can also read the web page's token. The gate protects against
 * an agent that works through the MCP tools and the agent HTTP API, as before.
 */
export const mcpKeyFile = (workspace: string) => join(configDir(), "mcp", workspaceHash(workspace) + ".key");

export function writeMcpKey(workspace: string): string {
  const key = randomBytes(24).toString("hex");
  const f = mcpKeyFile(workspace);
  try {
    mkdirSync(join(configDir(), "mcp"), { recursive: true });
    writeAtomic(f, JSON.stringify({ key, pid: process.pid }), { encoding: "utf8", mode: 0o600 });
    try { chmodSync(f, 0o600); } catch { /* Windows ignores mode bits */ }
  } catch { /* a read-only home: approving in the chat is then unavailable and approvals wait for the UI */ }
  return key;
}

export function readMcpKey(workspace: string): string | undefined {
  try { const d = JSON.parse(readFileSync(mcpKeyFile(workspace), "utf8")) as { key?: unknown }; return typeof d.key === "string" ? d.key : undefined; } catch { return undefined; }
}

/** Removes the file only if this process wrote it, like the discovery file. */
export function removeMcpKey(workspace: string): void {
  try { if ((JSON.parse(readFileSync(mcpKeyFile(workspace), "utf8")) as { pid?: number }).pid === process.pid) rmSync(mcpKeyFile(workspace), { force: true }); } catch { /* gone already */ }
}

export function keyMatches(expected: string, given: unknown): boolean {
  const a = Buffer.from(expected), b = Buffer.from(typeof given === "string" ? given : "");
  return a.length === b.length && timingSafeEqual(a, b);
}
