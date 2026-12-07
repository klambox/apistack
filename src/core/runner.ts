import { createHash } from "node:crypto";
import { checkAgainstContract } from "./schemas.js";
import { redactText, redactValue } from "./redact.js";
import type { Collection, Endpoint, Environment } from "./types.js";
import type { StoredCredential } from "./secrets.js";

export interface RunInput {
  collection: string;
  endpoint: string;
  env: string;
  input?: {
    path_params?: Record<string, string | number>;
    query?: Record<string, string | number | boolean>;
    headers?: Record<string, string>;
    body?: unknown;
  };
}

export interface ResolvedRequest {
  method: string;
  url: string;
  headers: Record<string, string>; // never contains credentials; those are applied at send time
  body?: string;
  /** Set for a form body (multipart or urlencoded): the ordered name/value pairs. Multipart is encoded at send time, because its boundary is random. */
  form?: { kind: "multipart" | "urlencoded"; fields: [string, string][] };
  profile?: string;
}

export type AuthProfile = NonNullable<Collection["auth_profiles"]>[string] & {
  apply?: { in?: "header" | "query" | "cookie"; name?: string; prefix?: string };
  token_extract?: { from?: "body" | "header"; path?: string; expires_in_path?: string };
};

export const CREDENTIAL_HEADERS = /^(authorization|cookie|x-api-key|proxy-authorization)$/i;

export function profileFor(endpoint: Endpoint, collection: Collection): string | undefined {
  if (endpoint.auth?.none) return undefined;
  return endpoint.auth?.profile ?? collection.default_auth_profile;
}

/** Fills the endpoint template. Throws a readable error on a missing path parameter. */
export function resolveRequest(collection: Collection, endpoint: Endpoint, env: Environment, input: RunInput["input"] = {}): ResolvedRequest {
  if (!env.url) throw new Error(`Environment ${env.name} has no URL. Set one in Settings, Environments.`);
  const base = env.url.replace(/\/+$/, "") + (endpoint.base_path ?? collection.base_path ?? "");
  let path = endpoint.path.replace(/\{([^}]+)\}/g, (_m, name: string) => {
    const v = input.path_params?.[name];
    if (v === undefined) throw new Error(`Missing path parameter ${name}`);
    return encodeURIComponent(String(v));
  });
  const u = new URL(base.replace(/\/+$/, "") + path);
  for (const [k, v] of Object.entries(input.query ?? {})) u.searchParams.set(k, String(v));
  const headers: Record<string, string> = {};
  const declared = (endpoint.request as { headers?: Record<string, string> } | undefined)?.headers ?? {};
  for (const [k, v] of Object.entries({ ...declared, ...(input.headers ?? {}) })) {
    if (CREDENTIAL_HEADERS.test(k)) throw new Error(`Header ${k} is a credential header; credentials come from the auth profile`);
    headers[k] = v;
  }
  let body: string | undefined;
  let form: ResolvedRequest["form"];
  const ctKey = Object.keys(headers).find((h) => h.toLowerCase() === "content-type");
  const kind = formKind(ctKey ? headers[ctKey] : (endpoint.request as { body?: { content_type?: string } } | undefined)?.body?.content_type);
  if (input.body !== undefined && kind && input.body !== null && typeof input.body === "object" && !Array.isArray(input.body)) {
    const fields: [string, string][] = [];
    for (const [k, v] of Object.entries(input.body as Record<string, unknown>)) {
      if (v === null || v === undefined) continue; // an empty slot in the form is a field that is not sent
      if (typeof v === "object") throw new Error(`Form field ${k} must be a string, number or boolean. Nested values and files are not supported in a form body.`);
      fields.push([k, String(v)]);
    }
    form = { kind, fields };
    // The content type of a multipart body carries its boundary, which fetch writes itself; a fixed one here would not match the body.
    if (ctKey) delete headers[ctKey];
    if (kind === "urlencoded") { body = new URLSearchParams(fields).toString(); headers["content-type"] = "application/x-www-form-urlencoded"; }
  } else if (input.body !== undefined) {
    if (kind === "multipart") throw new Error("A multipart/form-data body must be an object of field names and values.");
    body = typeof input.body === "string" ? input.body : JSON.stringify(input.body);
    if (!ctKey) headers["content-type"] = kind === "urlencoded" ? "application/x-www-form-urlencoded" : "application/json";
  }
  return { method: endpoint.method, url: u.toString(), headers, body, form, profile: profileFor(endpoint, collection) };
}

/** multipart/form-data or application/x-www-form-urlencoded, whatever the parameters after the type. */
export function formKind(contentType: string | undefined): "multipart" | "urlencoded" | undefined {
  const t = (contentType ?? "").split(";")[0].trim().toLowerCase();
  return t === "multipart/form-data" ? "multipart" : t === "application/x-www-form-urlencoded" ? "urlencoded" : undefined;
}

/** What goes on the wire. A multipart body is a FormData, so fetch picks the boundary and writes the content-type header. */
export function wireBody(req: ResolvedRequest): string | FormData | undefined {
  if (req.form?.kind === "multipart") { const fd = new FormData(); for (const [k, v] of req.form.fields) fd.append(k, v); return fd; }
  return req.body;
}

/** Names of body fields the schema marks as secret (format: password, or writeOnly). Their values are redacted wherever a request is stored or shown. */
export function secretFormFields(endpoint: Endpoint): string[] {
  const props = (endpoint.request as { body?: { schema?: { properties?: Record<string, { format?: string; writeOnly?: boolean }> } } } | undefined)?.body?.schema?.properties ?? {};
  return Object.entries(props).filter(([, p]) => p && (p.format === "password" || p.writeOnly === true)).map(([k]) => k);
}

/**
 * Identifies what a human approved: the request template and inputs, the environment, the profile name.
 * Excludes injected credentials, timestamps and generated ids, so a token refresh does not void an approval.
 */
export function snapshotHash(collection: string, endpoint: Endpoint, env: string, req: ResolvedRequest): string {
  const canon = JSON.stringify({
    collection, endpoint: endpoint.id, method: req.method, url: req.url, headers: sortObj(req.headers),
    body: req.body ?? null, ...(req.form ? { form: req.form } : {}), env, profile: req.profile ?? null,
    contract: { path: endpoint.path, requires_human: endpoint.requires_human, safety: endpoint.safety ?? null },
  });
  return createHash("sha256").update(canon).digest("hex");
}

function sortObj(o: Record<string, string>) {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
}

export function applyCredential(req: ResolvedRequest, cred: StoredCredential | undefined, profile: AuthProfile | undefined): { url: string; headers: Record<string, string> } {
  const headers = { ...req.headers };
  let url = req.url;
  if (!cred || !profile) return { url, headers };
  const where = profile.apply?.in ?? "header";
  const name = profile.apply?.name ?? (profile.type === "api_key" ? "X-API-Key" : "Authorization");
  let value = cred.value;
  if (profile.type === "basic") value = "Basic " + Buffer.from(cred.value).toString("base64");
  else if (profile.apply?.prefix !== undefined) value = profile.apply.prefix + value;
  else if (profile.type !== "api_key") value = "Bearer " + value;
  if (where === "header") headers[name] = value;
  else if (where === "query") {
    const u = new URL(url);
    u.searchParams.set(name, cred.value);
    url = u.toString();
  } else headers["cookie"] = `${name}=${cred.value}`;
  return { url, headers };
}

export interface RawResponse { status: number; headers: Record<string, string>; text: string; ms: number; bytes?: Buffer }

/** Responses that are not text (a PDF, an image, a zip) are kept as bytes so the human can download them as they are. */
const TEXTUAL = /json|text|xml|javascript|yaml|csv|x-www-form-urlencoded|html|svg/i;
const MAX_FILE_BYTES = 25_000_000;

export async function send(
  fetchImpl: typeof fetch,
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: string | FormData,
  timeoutMs = 30_000,
): Promise<RawResponse> {
  const t0 = Date.now();
  // redirect: manual, so a redirect cannot carry a credential to another host.
  const res = await fetchImpl(url, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  const h: Record<string, string> = {};
  res.headers.forEach((v, k) => { h[k] = v; });
  const type = h["content-type"] ?? "";
  if (type && !TEXTUAL.test(type)) {
    const bytes = Buffer.from(await res.arrayBuffer()).subarray(0, MAX_FILE_BYTES);
    return { status: res.status, headers: h, text: "", ms: Date.now() - t0, bytes };
  }
  const text = (await res.text()).slice(0, 2_000_000);
  return { status: res.status, headers: h, text, ms: Date.now() - t0 };
}

export interface RunResult {
  id: string;
  at: string;
  actor: "human" | "agent";
  approval_id?: string;
  collection: string;
  endpoint: string;
  env: string;
  request: { method: string; url: string };
  status: number;
  ms: number;
  headers: Record<string, string>;
  body: unknown;
  truncated: boolean;
  /** When truncated: how many characters the whole (masked) response had, and how many were kept. The drift check and schema learning saw all of it. */
  size?: number;
  shown?: number;
  drift: string[];
  /** Set when the response was a file. Only its description is stored; the bytes stay in memory for the human to download. */
  file?: { content_type: string; size: number; filename?: string };
  /** What was sent, redacted. */
  input?: unknown;
  /** The exact response text, when nothing in it was masked. Only given to the person who ran it, never written to runs/. */
  text?: string;
  /** In memory only, for the person who ran it: the whole masked response text when it was cut for display. Never written to runs/. */
  full?: string;
  /** In memory only: the whole masked response as data, so schema learning is not left with a cut-off string. */
  fullBody?: unknown;
}

export const MAX_BODY_CHARS = 20_000;
/** The cap on the response kept in run records and shown to an agent: `limits.response_chars` in apistack.yaml, else this. */
export const responseLimit = (limit?: number): number => (typeof limit === "number" && limit >= 1000 ? Math.floor(limit) : MAX_BODY_CHARS);

/** Turns a raw response into what an agent may see: contract drift checked first, then redacted and truncated. */
export function summarize(
  base: Pick<RunResult, "id" | "at" | "actor" | "approval_id" | "collection" | "endpoint" | "env">,
  endpoint: Endpoint,
  req: { method: string; url: string; hadBody?: boolean },
  raw: RawResponse,
  secrets: string[],
  maxChars: number = MAX_BODY_CHARS,
): RunResult {
  let parsed: unknown = raw.text;
  try { parsed = raw.text ? JSON.parse(raw.text) : ""; } catch { /* not JSON, keep text */ }
  const type = raw.headers["content-type"] ?? "";
  const file = raw.bytes ? { content_type: type, size: raw.bytes.length, filename: /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(raw.headers["content-disposition"] ?? "")?.[1] } : undefined;
  if (file) parsed = `[file: ${type || "unknown type"}, ${file.size} bytes${file.filename ? ", " + file.filename : ""}]`;
  const drift: string[] = [];
  const contract = endpoint.responses?.[String(raw.status)] ?? endpoint.responses?.default;
  if (!contract) drift.push(`status ${raw.status} is not documented in the contract`);
  else if (contract.schema && typeof parsed === "object") drift.push(...checkAgainstContract(contract.schema, parsed));
  // A body that was typed without its "body" key goes out with no body, and the server answers 415 (or a vague 400). Say what happened, not only that the status is undocumented.
  if (req.hadBody === false && endpoint.request && (endpoint.request as { body?: unknown }).body && (raw.status === 415 || ((raw.status === 400 || raw.status === 422) && /body|content[- ]type|required|empty/i.test(raw.text.slice(0, 2000))))) {
    drift.push('this request had no body, but the endpoint documents one. The Payload needs a "body" key (the body typed at the top level is not sent).');
  }
  const whole = redactValue(parsed, secrets);
  let body = whole;
  let truncated = false;
  const asText = typeof body === "string" ? body : JSON.stringify(body);
  // When redaction changed nothing in a JSON response, the exact text the server sent is kept, so the person sees it as it came (compact, spaced,
  // key order and number spelling untouched) and formats it themselves if they want. When something was masked only the masked copy exists.
  const asSent = typeof parsed === "object" && parsed !== null && JSON.stringify(parsed) === asText;
  let text: string | undefined;
  let full: string | undefined;
  if (asText.length > maxChars) { body = asSent ? raw.text.slice(0, maxChars) : asText.slice(0, maxChars); truncated = true; full = asSent ? raw.text : asText; }
  else if (asSent) text = raw.text;
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw.headers)) if (!CREDENTIAL_HEADERS.test(k) && k.toLowerCase() !== "set-cookie") headers[k] = redactText(v, secrets);
  return { ...base, request: { method: req.method, url: redactText(req.url, secrets) }, status: raw.status, ms: raw.ms, headers, body, truncated, ...(truncated ? { size: asText.length, shown: maxChars } : {}), drift, ...(text !== undefined ? { text } : {}), ...(full !== undefined ? { full, fullBody: whole } : {}), ...(file ? { file } : {}) };
}
