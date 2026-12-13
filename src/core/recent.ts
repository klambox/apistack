import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { payloadLabel } from "./payloads.js";
import { join, relative, sep } from "node:path";
import { parse } from "yaml";
import { walkEndpoints } from "./workspace.js";

/**
 * What changed in the workspace lately, for the AI: it replaces a notice for every small thing. Two sources: the audit log, which knows
 * who did what and what was deleted, and the modification times of the files, which catch what was written without the tool (an editor,
 * a git pull, an agent writing YAML). Only names and ids come out, never a request or a value; history and runs are never looked at.
 */
export interface Change {
  at: string;
  kind: "endpoint" | "payload" | "collection" | "folder" | "flow";
  action: "added" | "changed" | "moved" | "deleted";
  by: "human" | "agent" | "apistack" | "outside the tool";
  collection?: string; endpoint?: string; id?: string; name?: string;
  /** Given for what was written outside the tool: a file that does not load has no id to show. */
  file?: string;
}

/** The audit events that are changes to what the workspace holds. Everything else (logins, tokens, runs) is left out on purpose. */
const EVENTS: Record<string, [Change["kind"], Change["action"]]> = {
  endpoint_created: ["endpoint", "added"], endpoint_saved: ["endpoint", "changed"], endpoint_moved: ["endpoint", "moved"], endpoint_deleted: ["endpoint", "deleted"],
  schema_promoted: ["endpoint", "changed"], payload_created: ["payload", "added"], payload_saved: ["payload", "changed"], payload_deleted: ["payload", "deleted"],
  folder_created: ["folder", "added"], folder_deleted: ["folder", "deleted"], collection_created: ["collection", "added"], collection_updated: ["collection", "changed"],
};

export const RECENT_DAYS = 7;
export const RECENT_LIMIT = 50;
const TAIL_BYTES = 512 * 1024;       // the log only grows: it is read from the end, further back until it reaches `since`
const MAX_TAIL_BYTES = 32 * 1024 * 1024;
/** Actions that write workspace files but are no change to report: they only say the tool wrote the file. */
const ALSO_WRITES = new Set(["auth_profile_added"]);
const ALL_COLLECTIONS = new Set(["collections_reordered"]);   // one line, several collection files
const SLACK = 5_000;             // a file written by the tool carries about the time of its audit line

const keyOf = (c: Pick<Change, "kind" | "collection" | "endpoint" | "id">) => [c.kind, c.collection, c.endpoint, c.id].join("|");

function auditTail(root: string, since: number): { lines: Record<string, unknown>[]; complete: boolean } {
  const file = join(root, "audit.log");
  if (!existsSync(file)) return { lines: [], complete: true };
  const size = statSync(file).size;
  const fd = openSync(file, "r");
  try {
    for (let want = TAIL_BYTES; ; want *= 4) {
      const from = Math.max(0, size - Math.min(want, MAX_TAIL_BYTES));
      const buf = Buffer.alloc(size - from);
      readSync(fd, buf, 0, buf.length, from);
      const raw = buf.toString("utf8").split("\n");
      if (from > 0) raw.shift();   // cut in the middle
      const lines = raw.flatMap((l) => { try { return l ? [JSON.parse(l) as Record<string, unknown>] : []; } catch { return []; } });
      const reached = from === 0 || Date.parse(String(lines[0]?.at)) < since - SLACK;
      if (reached || want >= MAX_TAIL_BYTES) return { lines, complete: reached };
    }
  } finally { closeSync(fd); }
}

const label = (file: string): string | undefined => {
  try { return payloadLabel(parse(readFileSync(file, "utf8")) as Record<string, unknown>).slice(0, 200) || undefined; } catch { return undefined; }
};
const dirs = (dir: string) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : []);
const yamls = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? yamls(join(dir, e.name)) : e.name.endsWith(".yaml") ? [join(dir, e.name)] : [])) : []);
const field = (file: string, name: "id" | "name"): string | undefined => {
  try { const v = (parse(readFileSync(file, "utf8")) as Record<string, unknown> | null)?.[name]; return typeof v === "string" ? v.slice(0, 200) : undefined; } catch { return undefined; }
};

/** Files changed at or after `since`. Only those are opened. */
function fileChanges(root: string, since: number): Change[] {
  const out: Change[] = [];
  const add = (file: string, what: () => Omit<Change, "at" | "action" | "by" | "file">) => {
    let at: number;
    try { at = statSync(file).mtimeMs; } catch { return; }
    if (at >= since) out.push({ ...what(), at: new Date(at).toISOString(), action: "changed", by: "outside the tool", file: relative(root, file).split(sep).join("/") });
  };
  for (const collection of dirs(join(root, "collections"))) {
    const home = join(root, "collections", collection);
    add(join(home, "collection.yaml"), () => ({ kind: "collection", collection }));
    for (const { file } of walkEndpoints(join(home, "endpoints")).files) add(file, () => ({ kind: "endpoint", collection, endpoint: field(file, "id") }));
  }
  for (const collection of dirs(join(root, "payloads"))) {
    for (const endpoint of dirs(join(root, "payloads", collection))) {
      for (const file of yamls(join(root, "payloads", collection, endpoint))) add(file, () => ({ kind: "payload", collection, endpoint, id: field(file, "id"), name: label(file) }));
    }
  }
  for (const file of yamls(join(root, "flows"))) add(file, () => ({ kind: "flow", id: field(file, "id") ?? field(file, "name") }));
  return out;
}

export function recentChanges(root: string, o: { since?: string; limit?: number } = {}): { now: string; since: string; changes: Change[]; more: number; complete: boolean } {
  const now = Date.now();
  const asked = o.since ? Date.parse(o.since) : now - RECENT_DAYS * 86_400_000;
  if (Number.isNaN(asked)) throw new Error("since must be a date and time, like 2026-01-31T08:00:00Z");
  const limit = Math.min(Math.max(Math.trunc(o.limit ?? RECENT_LIMIT) || RECENT_LIMIT, 1), 500);

  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  const byKey = new Map<string, Change>(), lastSaid = new Map<string, number>();
  const log = auditTail(root, asked);
  let collectionsAt = -Infinity;
  for (const e of log.lines) {
    const type = String(e.type), known = EVENTS[type], at = Date.parse(String(e.at));
    if (Number.isNaN(at)) continue;
    if (ALL_COLLECTIONS.has(type)) collectionsAt = at;
    if (ALSO_WRITES.has(type)) lastSaid.set(keyOf({ kind: "collection", collection: text(e.collection) }), at);
    if (!known) continue;
    const [kind, action] = known;
    const c: Change = { at: String(e.at), kind, action, by: e.actor === "agent" ? "agent" : e.actor === "system" ? "apistack" : "human", collection: text(e.collection) };
    if (kind === "endpoint" || kind === "payload") c.endpoint = text(e.endpoint);
    if (kind === "payload") c.id = text(e.payload);
    if (kind === "folder") c.id = text(e.folder);
    lastSaid.set(keyOf(c), at);
    if (at < asked) continue;
    // one line for one thing: its newest change, except that something added and then edited is still new
    if (action === "changed" && byKey.get(keyOf(c))?.action === "added") c.action = "added";
    byKey.set(keyOf(c), c);
  }
  for (const c of byKey.values()) {
    if (c.kind !== "payload" || c.action === "deleted" || !c.collection || !c.endpoint || !c.id) continue;
    const name = label(join(root, "payloads", c.collection, c.endpoint, `${c.id}.yaml`));
    if (name) c.name = name;
  }
  for (const f of fileChanges(root, asked)) {
    const said = Math.max(lastSaid.get(keyOf(f)) ?? -Infinity, f.kind === "collection" ? collectionsAt : -Infinity);
    if (said >= Date.parse(f.at) - SLACK) continue;   // the tool wrote it, and the log says who
    byKey.set(keyOf(f), f);
  }
  const all = [...byKey.values()].sort((a, b) => b.at.localeCompare(a.at));
  return { now: new Date(now).toISOString(), since: new Date(asked).toISOString(), changes: all.slice(0, limit), more: Math.max(0, all.length - limit), complete: log.complete };
}
