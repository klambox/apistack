import { createHash, randomInt, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configDir, loadSettings } from "./config.js";
import { workspaceFile } from "./workspace-key.js";
import { writeAtomic } from "./atomic.js";

/**
 * Variables: named values the human keeps for filling payloads (an order id, a customer, a fresh GUID). Global, or tied to one environment.
 * A static one holds the value the person typed; a dynamic one (GUID, random string, random number, timestamp) makes a new value each time it
 * is used. Stored in one per-user file per workspace, outside the workspace. The human decides what goes in (typing a secret is their call);
 * the agent may read them (GET /api/agent/variables) but never change them: every write route is behind the UI token.
 */
export type VarKind = "text" | "number" | "boolean" | "guid" | "random_string" | "random_number" | "timestamp";
export const KINDS: VarKind[] = ["text", "number", "boolean", "guid", "random_string", "random_number", "timestamp"];
export const DYNAMIC: VarKind[] = ["guid", "random_string", "random_number", "timestamp"];
export const isDynamic = (k: string): boolean => (DYNAMIC as string[]).includes(k);

export interface VarOptions {
  /** guid: lower (default), upper or nodash. */
  format?: string;
  /** random_string: how many characters (1 to 128) and which: alnum (default), alpha, digits, hex, lower. */
  length?: number; charset?: string;
  /** random_number: whole numbers from min to max. */
  min?: number; max?: number;
  /** timestamp: iso (default), unix (seconds) or unix_ms, moved by offset_seconds from now. */
  offset_seconds?: number;
}
export interface Variable {
  id: string;
  name: string;
  scope: "global" | "env";
  env?: string;
  kind: VarKind;
  /** Static kinds only. */
  value?: string | number | boolean;
  options?: VarOptions;
}
interface File { version: 1; items: Variable[] }

export const MAX_VARIABLES = 200;
export const MAX_TEXT = 2000;
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,59}$/;
const ENV = /^[A-Za-z0-9._:-]{1,120}$/;
const CHARSETS: Record<string, string> = { alnum: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", alpha: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ", digits: "0123456789", hex: "0123456789abcdef", lower: "abcdefghijklmnopqrstuvwxyz" };

const file = (workspace: string) => workspaceFile(configDir(), "variables", workspace, ".json", () => loadSettings().recent_workspaces);
export const idOf = (v: Pick<Variable, "name" | "scope" | "env">) => createHash("sha256").update([v.scope, v.scope === "env" ? v.env : "", v.name].join("\n")).digest("hex").slice(0, 12);
const int = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.trunc(v))) : d);

/** Cleans the generator settings of a kind down to the keys that kind uses, with sane limits. */
function cleanOptions(kind: VarKind, raw: unknown): VarOptions | undefined {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (kind === "guid") return { format: r.format === "upper" || r.format === "nodash" ? r.format : "lower" };
  if (kind === "random_string") return { length: int(r.length, 1, 128, 16), charset: typeof r.charset === "string" && r.charset in CHARSETS ? r.charset : "alnum" };
  if (kind === "random_number") { const min = int(r.min, -1e9, 1e9, 0), max = int(r.max, -1e9, 1e9, 1_000_000); return { min: Math.min(min, max), max: Math.max(min, max) }; }
  if (kind === "timestamp") return { format: r.format === "unix" || r.format === "unix_ms" ? r.format : "iso", offset_seconds: int(r.offset_seconds, -3_153_600_000, 3_153_600_000, 0) };
  return undefined;
}

/** Validates what the page sends. Throws a sentence the person can read. */
export function cleanVariable(raw: unknown): Variable {
  if (!raw || typeof raw !== "object") throw new Error("Not a variable");
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== "string" || !NAME.test(r.name)) throw new Error("A name starts with a letter or _ and uses letters, digits, _ . - (up to 60 characters).");
  const scope = r.scope === "env" ? "env" : "global";
  if (scope === "env" && (typeof r.env !== "string" || !ENV.test(r.env))) throw new Error("Pick the environment this variable belongs to.");
  const kind = r.kind as VarKind;
  if (!KINDS.includes(kind)) throw new Error("Unknown type");
  const v: Variable = { id: "", name: r.name, scope, ...(scope === "env" ? { env: r.env as string } : {}), kind };
  v.id = idOf(v);
  if (kind === "text") { if (typeof r.value !== "string") throw new Error("Type a value."); if (r.value.length > MAX_TEXT) throw new Error(`A text value is at most ${MAX_TEXT} characters.`); v.value = r.value; }
  else if (kind === "number") { const n = typeof r.value === "string" && r.value.trim() !== "" ? Number(r.value) : r.value; if (typeof n !== "number" || !Number.isFinite(n)) throw new Error("A number variable needs a number."); v.value = n; }
  else if (kind === "boolean") { if (typeof r.value !== "boolean") throw new Error("A boolean variable is true or false."); v.value = r.value; }
  else v.options = cleanOptions(kind, r.options);
  return v;
}

export function listVariables(workspace: string): Variable[] {
  try {
    const raw = JSON.parse(readFileSync(file(workspace), "utf8")) as Partial<File>;
    const out: Variable[] = [];
    for (const x of Array.isArray(raw.items) ? raw.items : []) { try { out.push(cleanVariable(x)); } catch { /* skip a bad entry */ } }
    return out.slice(0, MAX_VARIABLES);
  } catch { return []; }   // missing or corrupt: none
}
function save(workspace: string, items: Variable[]): void {
  try {
    const f = file(workspace);
    mkdirSync(join(configDir(), "variables"), { recursive: true });
    writeAtomic(f, JSON.stringify({ version: 1, items } satisfies File, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  } catch { /* read-only home */ }
}

/** Adds or replaces (same scope, environment and name is the same variable; `replaceId` lets an edit rename or move one). */
export function saveVariable(workspace: string, raw: unknown, replaceId?: string): Variable {
  const v = cleanVariable(raw);
  const items = listVariables(workspace);
  const rest = items.filter((x) => x.id !== v.id && x.id !== replaceId);
  if (rest.length >= MAX_VARIABLES) throw new Error(`At most ${MAX_VARIABLES} variables. Remove some first.`);
  const at = replaceId ? items.findIndex((x) => x.id === replaceId) : -1;
  if (replaceId && v.id !== replaceId && items.some((x) => x.id === v.id)) throw new Error("A variable with that name already exists there.");
  if (at >= 0) rest.splice(at, 0, v); else rest.push(v);
  save(workspace, rest);
  return v;
}
export function removeVariable(workspace: string, id: string): boolean {
  const items = listVariables(workspace), rest = items.filter((x) => x.id !== id);
  if (rest.length === items.length) return false;
  save(workspace, rest);
  return true;
}

/** A new value for a dynamic kind (or the stored value of a static one). */
export function valueOf(v: Variable, now = Date.now()): string | number | boolean {
  if (v.kind === "text" || v.kind === "number" || v.kind === "boolean") return v.value as string | number | boolean;
  const o = v.options ?? {};
  if (v.kind === "guid") { const g = randomUUID(); return o.format === "upper" ? g.toUpperCase() : o.format === "nodash" ? g.replaceAll("-", "") : g; }
  if (v.kind === "random_string") { const set = CHARSETS[o.charset ?? "alnum"] ?? CHARSETS.alnum!; let s = ""; for (let i = 0; i < (o.length ?? 16); i++) s += set[randomInt(set.length)]; return s; }
  if (v.kind === "random_number") return randomInt(o.min ?? 0, (o.max ?? 1_000_000) + 1);
  const t = now + (o.offset_seconds ?? 0) * 1000;
  return o.format === "unix" ? Math.floor(t / 1000) : o.format === "unix_ms" ? t : new Date(t).toISOString();
}
