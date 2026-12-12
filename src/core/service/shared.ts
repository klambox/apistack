import { createHash } from "node:crypto";
import { secretFormFields, type RunInput, type RunResult } from "../runner.js";
import { type SecretStore } from "../secrets.js";
import type { Endpoint } from "../types.js";

/** Types, limits and small helpers used by more than one part of the service. */
export interface Approval {
  id: string;
  created_at: string;
  status: "pending" | "approved" | "denied" | "stale" | "failed";
  collection: string;
  endpoint: string;
  env: string;
  input: RunInput["input"];
  snapshot_hash: string;
  summary: { method: string; url: string; production: boolean; reason: string };
  decided_at?: string;
  /** Where the decision was made: the web UI, or the person's own MCP client (a dialog in the chat). Absent on older records, which were all the UI. */
  decided_via?: "ui" | "mcp_elicitation";
  /** The MCP client that showed the dialog (its own name and version, not anything the agent said). */
  decided_client?: string;
  run_id?: string;
  error?: string;
}

/** What an MCP client needs to ask the person in the chat, all taken from the server's own records (the request as it would be sent), never from the agent's words. */
export interface ChatApprovalInfo { enabled: boolean; collection: string; endpoint: string; env: string; safety: string; body_fields: string[]; snapshot_hash: string }

export type AgentRunOutcome =
  | { status: "done"; run: RunResult }
  | { status: "pending_approval"; approval_id: string; reason: string; summary: Approval["summary"]; chat?: ChatApprovalInfo }
  | { status: "needs_login"; profile: string; message: string }
  | { status: "refused"; reason: string };

export interface DecidedHow { via: "ui" | "mcp_elicitation"; client?: string }

export interface ServiceOptions {
  workspaceRoot: string;
  secrets: SecretStore;
  fetchImpl?: typeof fetch;
}

export const SAFE_ID = /^[A-Za-z0-9-]+$/;
export const MAX_RUNS = 500;
/** Replaces the value of every schema-declared secret field (format: password) in a stored request body. */
export function maskFormBody(body: unknown, ep: Endpoint): unknown {
  const names = secretFormFields(ep);
  if (!names.length || !body || typeof body !== "object" || Array.isArray(body)) return body;
  const o = { ...(body as Record<string, unknown>) };
  for (const n of names) if (n in o && o[n] !== null && o[n] !== "") o[n] = "[redacted]";
  return o;
}
export function maskFormSecrets(input: unknown, ep: Endpoint): unknown {
  if (!input || typeof input !== "object") return input;
  const i = input as { body?: unknown };
  return i.body === undefined ? input : { ...i, body: maskFormBody(i.body, ep) };
}
export interface LoginResult {
  ok: boolean; message: string; expires_at?: string;
  /** The login response with the token and every known secret masked. For the person only: never stored. */
  response?: { status: number; ms: number; headers: Record<string, string>; body: unknown; truncated: boolean; revealed?: boolean };
}
/** Replaces known secret values only, by value, leaving key names alone (unlike redactValue, which also masks by key name). */
export function maskValues(v: unknown, secrets: readonly string[]): unknown {
  const known = secrets.filter((x) => x.length >= 4);
  const walk = (x: unknown): unknown => {
    if (typeof x === "string") return known.reduce((s, k) => s.split(k).join("[redacted]"), x);
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === "object") return Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([k, y]) => [k, walk(y)]));
    return x;
  };
  return walk(v);
}
export function safeJson(text: string): unknown { try { return JSON.parse(text); } catch { return text; } }


export const COLLECTION_NAME = /^[a-z0-9][a-z0-9_-]*$/;
export const ENDPOINT_ID = /^[a-z0-9][a-z0-9._-]*$/;
/** The exp claim of a JWT in milliseconds, or undefined. Read only; we never trust it for anything but a reminder. */
export function jwtExpiry(token: string): number | undefined {
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  try {
    const exp = (JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { exp?: unknown }).exp;
    return typeof exp === "number" && exp > 0 ? exp * 1000 : undefined;
  } catch { return undefined; }
}

export const hashOf = (s: string) => createHash("sha256").update(s).digest("hex");

export interface FieldRow { path: string; types: string[]; seen: number; of: number; required: boolean; format?: string; sample?: unknown; declared: "ok" | "missing" | "type" | "undeclared"; promote_path?: string }

export function fieldRows(root: import("../learn.js").Node, diffs: import("../learn.js").Diff[]): FieldRow[] {
  const byPath = new Map(diffs.map((d) => [d.path, d.kind]));
  const undeclared = byPath.get("") === "undeclared";
  const rows: FieldRow[] = [];
  // A field inside a missing parent has no diff of its own: promoting the parent brings it along.
  const walk = (node: import("../learn.js").Node, path: string, parentCount: number, missingAncestor?: string) => {
    const kind = byPath.get(path);
    const strings = node.t.string ?? 0;
    const fmt = node.fmt && Object.entries(node.fmt).find(([, c]) => c === strings)?.[0];
    const missing = missingAncestor ?? (kind === "missing_in_declared" ? path : undefined);
    if (path) rows.push({
      path, types: Object.keys(node.t), seen: node.n, of: parentCount, required: node.n === parentCount, format: fmt, sample: node.samples?.[0],
      declared: undeclared ? "undeclared" : missing ? "missing" : kind === "type_mismatch" ? "type" : "ok",
      ...(missing ? { promote_path: missing } : {}),
    });
    const objects = node.t.object ?? 0;
    if (node.props) for (const [k, v] of Object.entries(node.props)) walk(v, path ? `${path}.${k}` : k, objects, missing);
    if (node.items) walk(node.items, `${path}[]`, node.items.n, missing);
  };
  walk(root, "", root.n);
  return rows;
}

/** Whether the endpoint's body is sent as a form, where every field travels as text. */
export const isFormEndpoint = (ep: Endpoint) => /^(multipart\/form-data|application\/x-www-form-urlencoded)/i.test((ep.request as { body?: { content_type?: string } } | undefined)?.body?.content_type ?? "");
