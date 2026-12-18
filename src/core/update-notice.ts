import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { parse, stringify } from "yaml";
import { writeAtomic } from "./atomic.js";
import { writeAgents } from "./agents-md.js";
import { compareVersions, ENGINE_DIR, releasesSince, toolVersion } from "./releases.js";

/** The last version that opened the workspace. It travels with the workspace, so people sharing it are told once. */
export const MARKER = ".apistack-version.json";
/** The version before the marker existed: a workspace without one was last used by this or something older. */
const BEFORE_MARKER = "0.12.0";
export const UPDATE_TYPE = "tool.updated";
/** How a person gets the newest apistack. Said wherever a version is out of step. */
export const UPDATE_COMMAND = "npx klambox apistack update";

export function lastVersion(root: string): string {
  try {
    const v = (JSON.parse(readFileSync(join(root, MARKER), "utf8")) as { tool?: unknown }).tool;
    if (typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v)) return v;
  } catch { /* none yet */ }
  return BEFORE_MARKER;
}

/** What to tell an agent whose apistack is older than the one that last opened the workspace: it may not read the newer files. Empty otherwise. */
export function olderThanWorkspace(root: string, version = toolVersion()): string {
  const last = lastVersion(root);
  return compareVersions(last, version) > 0
    ? `This workspace was last opened by apistack ${last}, newer than this ${version}: files may show as invalid. Ask the person to stop \`apistack serve\` and close the MCP server, run \`${UPDATE_COMMAND}\`, then start them again. Do not "fix" those files.`
    : "";
}

export function writeMarker(root: string, version = toolVersion()): void {
  writeAtomic(join(root, MARKER), JSON.stringify({ version: 1, tool: version }, null, 2) + "\n", "utf8");
}

/** The bundled sample is part of the repository: opening it must not change it. */
function isSample(root: string): boolean {
  const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
  const rel = relative(join(real(ENGINE_DIR), "samples"), real(root));
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel);
}

interface Item { id: string; type?: string; status?: string; payload?: { from?: string; to?: string } }
const updateItems = (inbox: string): Item[] =>
  (existsSync(inbox) ? readdirSync(inbox) : []).filter((f) => f.endsWith(".yaml")).flatMap((f) => {
    try { const it = parse(readFileSync(join(inbox, f), "utf8")) as Item; return it?.type === UPDATE_TYPE ? [it] : []; } catch { return []; }
  });
const OPEN = new Set(["new", "seen", "needs_human"]);

/**
 * Called when the server opens a workspace. A newer version than the one recorded leaves exactly one open item for the agent,
 * covering everything since it was last used, and refreshes the managed block of AGENTS.md. It never lowers the record.
 */
export function announceUpdate(root: string, version = toolVersion()): boolean {
  try {
    if (isSample(root)) return false;
    const last = lastVersion(root);
    if (compareVersions(last, version) >= 0) return false;
    const inbox = join(root, "inbox");
    const items = updateItems(inbox);
    let made = false;
    if (!items.some((i) => i.payload?.to === version)) {
      const open = items.find((i) => OPEN.has(i.status ?? ""));   // an unread older one is widened, not joined by a second
      const from = open?.payload?.from ?? last;
      const now = new Date();
      const id = open?.id ?? `${now.toISOString().slice(0, 10).replaceAll("-", "")}-${now.toISOString().slice(11, 19).replaceAll(":", "")}-${randomUUID().slice(0, 4)}`;
      const notes = releasesSince(from, version);
      mkdirSync(inbox, { recursive: true });
      writeAtomic(join(inbox, `${id}.yaml`), stringify({
        schema_version: 1, id, created_at: now.toISOString(), actor: "system", kind: "notice", type: UPDATE_TYPE,
        message: `apistack was updated from ${from} to ${version}${notes.some((n) => n.breaking) ? " (has breaking changes)" : ""}. Read payload.releases, do their agent_actions, check \`apistack info\`, then close this item. If you connect through MCP, your MCP server may have started before this update: ask the person to restart it. Every other machine using this workspace needs \`${UPDATE_COMMAND}\`, run with apistack and its MCP server stopped.`,
        payload: { from, to: version, releases: notes }, status: "new",
      }), "utf8");
      made = true;
    }
    writeAgents(root, { onlyRefresh: true });
    writeMarker(root, version);
    return made;
  } catch { return false; /* a read-only workspace still opens; it is tried again next time */ }
}
