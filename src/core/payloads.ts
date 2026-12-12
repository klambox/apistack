import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync } from "node:fs";
import { basename, join } from "node:path";
import { parse } from "yaml";
import { validate } from "./schemas.js";
import { COLLECTION_NAME, ENDPOINT_ID, hashOf } from "./service/shared.js";

/**
 * The payload files of a workspace. They are read only when asked for, never as part of loading the workspace, so they cost
 * nothing per request and do not count toward the workspace size limit. Every path part is checked here before it is joined.
 */
export interface PayloadRequest { path_params?: Record<string, unknown>; query?: Record<string, unknown>; headers?: Record<string, string>; body?: unknown }
export interface Payload {
  schema_version: 1; id: string; name: string; note?: string; tags?: string[];
  saved_by: "human" | "ai"; created_at: string; updated_at: string; request: PayloadRequest;
}
export type StoredPayload = Payload & { hash: string };

export const PAYLOAD_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const MAX_PAYLOAD_BYTES = 256 * 1024;

export function payloadDir(root: string, collection: string, endpoint: string): string {
  if (!COLLECTION_NAME.test(collection)) throw new Error("Invalid collection name");
  if (!ENDPOINT_ID.test(endpoint)) throw new Error("Invalid endpoint id");
  return join(root, "payloads", collection, endpoint);
}

export function payloadFile(root: string, collection: string, endpoint: string, id: string): string {
  if (!PAYLOAD_ID.test(id)) throw new Error("Invalid payload id");
  return join(payloadDir(root, collection, endpoint), `${id}.yaml`);
}

const yamlNames = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".yaml")).sort() : []);

/** The payloads of one endpoint, newest change first. A file that does not load is reported and skipped, never silently. */
export function readPayloads(root: string, collection: string, endpoint: string): { payloads: StoredPayload[]; problems: string[] } {
  const dir = payloadDir(root, collection, endpoint);
  const payloads: StoredPayload[] = [], problems: string[] = [];
  for (const n of yamlNames(dir)) {
    const label = `payloads/${collection}/${endpoint}/${n}`;
    try {
      const text = readFileSync(join(dir, n), "utf8");
      if (text.length > MAX_PAYLOAD_BYTES) { problems.push(`${label}: over ${MAX_PAYLOAD_BYTES / 1024} KB, not read`); continue; }
      const data = parse(text) as Payload;
      const errs = validate("payload", data);
      if (errs.length) { problems.push(...errs.map((e) => `${label}: ${e}`)); continue; }
      if (`${data.id}.yaml` !== n) { problems.push(`${label}: id "${data.id}" does not match the file name`); continue; }
      payloads.push({ ...data, hash: hashOf(text) });
    } catch (e) { problems.push(`${label}: ${(e as Error).message}`); }
  }
  payloads.sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.name.localeCompare(b.name));
  return { payloads, problems };
}

/** How many payload files each "collection/endpoint" has. Counts files only: nothing is parsed. */
export function payloadCounts(root: string): Record<string, number> {
  const out: Record<string, number> = {};
  const top = join(root, "payloads");
  if (!existsSync(top)) return out;
  for (const c of readdirSync(top, { withFileTypes: true })) {
    if (!c.isDirectory() || !COLLECTION_NAME.test(c.name)) continue;
    for (const e of readdirSync(join(top, c.name), { withFileTypes: true })) {
      if (!e.isDirectory() || !ENDPOINT_ID.test(e.name)) continue;
      const n = yamlNames(join(top, c.name, e.name)).length;
      if (n) out[`${c.name}/${e.name}`] = n;
    }
  }
  return out;
}

/** Payload names by "collection/endpoint", for the search box. */
export function payloadNameIndex(root: string): Record<string, string[]> {
  return Object.fromEntries(Object.keys(payloadCounts(root)).map((k) => { const [c, e] = k.split("/"); return [k, readPayloads(root, c, e).payloads.map((p) => p.name)]; }));
}

/** Everything that does not load, across the workspace, for `apistack info`. */
export function payloadProblems(root: string): string[] {
  return Object.keys(payloadCounts(root)).flatMap((k) => { const [c, e] = k.split("/"); return readPayloads(root, c, e).problems; });
}

export const trashStamp = () => new Date().toISOString().replace(/[:.]/g, "-");

/** Moves the payloads of a deleted endpoint to .trash, so they can be put back by hand like the endpoint itself. */
export function trashPayloads(root: string, collection: string, endpoint: string): number {
  const dir = payloadDir(root, collection, endpoint);
  if (!existsSync(dir)) return 0;
  const n = yamlNames(dir).length;
  const trash = join(root, ".trash", collection, "payloads");
  mkdirSync(trash, { recursive: true });
  renameSync(dir, join(trash, `${basename(dir)}.${trashStamp()}`));
  try { rmdirSync(join(root, "payloads", collection)); } catch { /* other endpoints still have theirs */ }
  return n;
}

/** Keeps the payloads with a collection that is renamed. Returns how many files moved. */
export function renameCollectionPayloads(root: string, from: string, to: string): number {
  if (!COLLECTION_NAME.test(from) || !COLLECTION_NAME.test(to)) throw new Error("Invalid collection name");
  const dir = join(root, "payloads", from);
  if (!existsSync(dir)) return 0;
  const n = Object.entries(payloadCounts(root)).filter(([k]) => k.startsWith(from + "/")).reduce((s, [, v]) => s + v, 0);
  renameSync(dir, join(root, "payloads", to));
  return n;
}
