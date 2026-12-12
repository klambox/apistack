import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { stringify } from "yaml";
import { writeAtomic } from "../atomic.js";
import { MAX_PAYLOAD_BYTES, payloadDir, payloadFile, readPayloads, trashStamp, type Payload, type PayloadRequest, type StoredPayload } from "../payloads.js";
import { containsCredential } from "../redact.js";
import { CREDENTIAL_HEADERS } from "../runner.js";
import { validate } from "../schemas.js";
import type { Endpoint } from "../types.js";
import { DEFAULT_KEEP_DAYS, deleteHistory, normalizeRequest, readHistory, requestId } from "../history.js";
import { slugify } from "../workspace.js";
import { hashOf, isFormEndpoint } from "./shared.js";
import type { Core } from "./core.js";

export interface PayloadInput {
  collection: string; endpoint: string; id?: string; base_hash?: string;
  name?: unknown; note?: unknown; tags?: unknown; request?: unknown;
}

const SECRET_NAME = /^(pass(word|wd)?|pwd|passcode|secret|client_?secret|pin|token|access_?token|refresh_?token|api_?key)$/i;
const MASK = "[redacted]";

/** Fields the contract declares as secret, plus names that are secrets by any convention. */
function secretNames(ep: Endpoint): (k: string) => boolean {
  const props = ((ep.request as { body?: { schema?: { properties?: Record<string, { format?: string; writeOnly?: boolean }> } } } | undefined)?.body?.schema?.properties) ?? {};
  const declared = new Set(Object.entries(props).filter(([, v]) => v?.format === "password" || v?.writeOnly === true).map(([k]) => k));
  return (k) => declared.has(k) || SECRET_NAME.test(k);
}

/** What an AI client is shown: the request with every secret field blanked. The file itself keeps what was written. */
function maskForAgent(v: unknown, isSecret: (k: string) => boolean): unknown {
  if (Array.isArray(v)) return v.map((x) => maskForAgent(x, isSecret));
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, isSecret(k) && x !== null && x !== "" ? MASK : maskForAgent(x, isSecret)]));
}

/**
 * Saved payloads. A person's are stored exactly as written (the Save dialog says so). An AI client may not write a credential,
 * and is shown secret fields blanked. A login endpoint never has payloads: its request is a password.
 */
export class Payloads {
  constructor(private core: Core) {}

  private endpointOf(collection: string, id: string): Endpoint {
    const e = this.core.ws().collections.find((c) => c.meta.name === collection)?.endpoints.find((x) => x.id === id);
    if (!e) throw new Error(`Unknown endpoint ${collection}/${id}`);
    return e;
  }

  private writable(collection: string, id: string): Endpoint {
    const e = this.endpointOf(collection, id);
    if (e.role === "login") throw new Error("A login endpoint has no saved payloads: its request holds a password, which is never stored.");
    return e;
  }

  private find(collection: string, endpoint: string, id: string): StoredPayload {
    const p = readPayloads(this.core.o.workspaceRoot, collection, endpoint).payloads.find((x) => x.id === id);
    if (!p) throw new Error(`Unknown payload ${collection}/${endpoint}/${id}`);
    return p;
  }

  /** For the page: the stored payloads, and the examples written in the endpoint file (shown read only until they are moved here). */
  humanPayloads(collection: string, endpoint: string) {
    const ep = this.endpointOf(collection, endpoint);
    const login = ep.role === "login";
    const { payloads, problems } = login ? { payloads: [], problems: [] } : readPayloads(this.core.o.workspaceRoot, collection, endpoint);
    const examples = login ? [] : ep.examples ?? [];
    if (login) return { payloads: [], history: [], problems, login, examples, keep_days: this.keepDays() };
    return { ...this.withHistory(ep, collection, endpoint, payloads), problems, login, examples, keep_days: this.keepDays() };
  }

  /**
   * Everything under a folder, or a whole collection when the folder is empty, endpoint by endpoint. A login endpoint has nothing to
   * show, and an endpoint with nothing is left out.
   */
  humanPayloadScope(collection: string, folder: string) {
    const c = this.core.ws().collections.find((x) => x.meta.name === collection);
    if (!c) throw new Error(`Unknown collection ${collection}`);
    const f = this.core.cleanFolder(folder);
    const under = (id: string) => { const g = c.folders[id] ?? ""; return !f || g === f || g.startsWith(f + "/"); };
    const endpoints = c.endpoints.filter((e) => e.role !== "login" && under(e.id)).map((e) => ({ id: e.id, method: e.method, path: e.path, ...this.humanPayloads(collection, e.id) }))
      .filter((e) => e.payloads.length || e.history.length || e.examples.length || e.problems.length);
    return { endpoints, keep_days: this.keepDays() };
  }

  /**
   * Puts each run where the person looks for it. A saved payload with the same content as an entry carries that entry's latest run;
   * the history chip then stands for the run before it, so it exists only from the second run on. Entries no saved payload matches
   * show their latest run.
   */
  private withHistory(ep: Endpoint, collection: string, endpoint: string, payloads: StoredPayload[]) {
    const form = isFormEndpoint(ep);
    const entries = readHistory(this.core.o.workspaceRoot, collection, endpoint, this.keepDays());
    const byId = new Map(entries.map((e) => [e.id, e]));
    const saved = payloads.map((p) => ({ ...p, entry: requestId(normalizeRequest(p.request, form)) }));
    const taken = new Set(saved.map((p) => p.entry));
    // `entry` says which content a chip is, `uses` when it was sent: the calendar counts each content once a day. The page turns the
    // times into days, in the person's own time zone.
    return {
      payloads: saved.map((p) => ({ ...p, last_run: byId.get(p.entry)?.runs[0], recent: byId.get(p.entry)?.runs.slice(0, 4) ?? [], uses: byId.get(p.entry)?.runs.map((r) => r.at) ?? [] })),
      history: entries.flatMap((e) => {
        const before = taken.has(e.id) ? e.runs.slice(1) : e.runs;   // the latest run is the saved chip's when there is one
        return before.length ? [{ id: e.id, request: e.request, last_run: before[0], runs: e.runs.length, recent: before.slice(0, 4), uses: before.map((r) => r.at) }] : [];
      }).sort((a, b) => b.last_run.at.localeCompare(a.last_run.at)),
    };
  }

  private keepDays() { return this.core.ws().meta.history?.keep_days ?? DEFAULT_KEEP_DAYS; }

  humanDeleteHistory(collection: string, endpoint: string, id: string): { removed_runs: number } {
    this.endpointOf(collection, endpoint);
    const removed_runs = deleteHistory(this.core.o.workspaceRoot, collection, endpoint, id);
    this.core.audit.write({ type: "history_deleted", actor: "human", collection, endpoint, runs: removed_runs });
    return { removed_runs };
  }

  /**
   * Every chip of every endpoint, without its request: the page narrows the numbers in the tree by search and by day. A history chip
   * has no name of its own, so it carries the time the page names it by.
   */
  humanPayloadIndex() {
    const out: Record<string, { name?: string; at?: string; content: string; uses: string[] }[]> = {};
    for (const c of this.core.ws().collections) {
      for (const e of c.endpoints) {
        if (e.role === "login") continue;
        const d = this.humanPayloads(c.meta.name, e.id) as { payloads: (StoredPayload & { entry: string; uses: string[] })[]; history: { id: string; last_run: { at: string }; uses: string[] }[]; examples: unknown[] };
        const chips = [
          ...d.payloads.map((p) => ({ name: p.name, content: p.entry, uses: p.uses })),
          ...d.history.map((h) => ({ at: h.last_run.at, content: h.id, uses: h.uses })),
          ...d.examples.map((_, i) => ({ name: d.examples.length > 1 ? `Example ${i + 1}` : "Example", content: `example:${i}`, uses: [] })),
        ];
        if (chips.length) out[`${c.meta.name}/${e.id}`] = chips;
      }
    }
    return out;
  }

  agentListPayloads(collection: string, endpoint: string) {
    this.writable(collection, endpoint);
    const { payloads, problems } = readPayloads(this.core.o.workspaceRoot, collection, endpoint);
    return { payloads: payloads.map((p) => ({ id: p.id, name: p.name, note: p.note, tags: p.tags, saved_by: p.saved_by, updated_at: p.updated_at })), problems };
  }

  agentGetPayload(collection: string, endpoint: string, id: string) {
    const ep = this.writable(collection, endpoint);
    const p = this.find(collection, endpoint, id);
    return { ...p, request: maskForAgent(p.request, secretNames(ep)) as PayloadRequest };
  }

  humanSavePayload(input: PayloadInput) { return this.save(input, "human"); }

  agentSavePayload(input: PayloadInput) {
    const req = (input.request ?? {}) as PayloadRequest;
    if (containsCredential(input.request) || containsCredential(input.name) || containsCredential(input.note) || containsCredential(input.tags)) throw new Error("The payload looks like it contains a credential. Remove it: a person adds secrets in the tool.");
    if (JSON.stringify(req).includes(MASK)) throw new Error(`The payload holds ${MASK}, the mask you were shown for a secret field. Leave that field out, or ask the person to edit this payload.`);
    return this.save(input, "ai");
  }

  private save(input: PayloadInput, actor: "human" | "ai"): { id: string; hash: string } {
    const { collection, endpoint } = input;
    const ep = this.writable(collection, endpoint);
    const root = this.core.o.workspaceRoot;
    const request = (input.request ?? {}) as PayloadRequest;
    for (const k of Object.keys(request.headers ?? {})) if (CREDENTIAL_HEADERS.test(k)) throw new Error(`Header ${k} is a credential header; credentials come from the auth profile`);
    const now = new Date().toISOString();
    let old: StoredPayload | undefined;
    if (input.id) {
      old = this.find(collection, endpoint, input.id);
      if (old.hash !== input.base_hash) throw new Error("The payload changed on disk since you opened it. Reload and try again.");
      // An agent may not overwrite a secret it was never shown.
      if (actor === "ai" && JSON.stringify(maskForAgent(old.request, secretNames(ep))) !== JSON.stringify(old.request)) throw new Error("This payload has secret fields. Save a new one without them, or ask the person to edit it.");
    }
    const name = String(input.name ?? old?.name ?? "").trim();
    const note = String(input.note ?? old?.note ?? "").trim();
    const tags = (input.tags ?? old?.tags ?? []) as string[];
    const id = old?.id ?? `${slugify(name).slice(0, 40).replace(/-+$/, "") || "payload"}-${randomBytes(3).toString("hex")}`;
    const data: Payload = {
      schema_version: 1, id, name, ...(note ? { note } : {}), ...(Array.isArray(tags) && !tags.length ? {} : { tags }),
      saved_by: old?.saved_by ?? actor, created_at: old?.created_at ?? now, updated_at: now, request,
    };
    const problems = validate("payload", data);
    if (problems.length) throw new Error(problems.join("; "));
    const text = stringify(data, { aliasDuplicateObjects: false });
    if (text.length > MAX_PAYLOAD_BYTES) throw new Error(`A payload can be at most ${MAX_PAYLOAD_BYTES / 1024} KB.`);
    mkdirSync(payloadDir(root, collection, endpoint), { recursive: true });
    writeAtomic(payloadFile(root, collection, endpoint, id), text, "utf8");
    this.core.audit.write({ type: old ? "payload_saved" : "payload_created", actor: actor === "ai" ? "agent" : "human", collection, endpoint, payload: id });
    if (actor === "human" && !old) this.core.notice("payload.added", { collection, endpoint }, `Human saved a payload "${name}" for ${collection}/${endpoint}.`);
    return { id, hash: hashOf(text) };
  }

  /** The file is moved to .trash, like other deletions here. */
  humanDeletePayload(collection: string, endpoint: string, id: string): { trashed: string } {
    const root = this.core.o.workspaceRoot;
    const file = payloadFile(root, collection, endpoint, id);
    if (!existsSync(file)) throw new Error(`Unknown payload ${collection}/${endpoint}/${id}`);
    const trash = join(root, ".trash", collection, "payloads", endpoint);
    mkdirSync(trash, { recursive: true });
    const dest = join(trash, `${id}.${trashStamp()}.yaml`);
    writeAtomic(dest, readFileSync(file, "utf8"), "utf8");
    unlinkSync(file);
    this.core.audit.write({ type: "payload_deleted", actor: "human", collection, endpoint, payload: id });
    this.core.notice("payload.removed", { collection, endpoint }, `Human deleted a payload of ${collection}/${endpoint}. Its file is in .trash.`);
    return { trashed: dest };
  }
}
