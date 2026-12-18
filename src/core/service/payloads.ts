import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { stringify } from "yaml";
import { writeAtomic } from "../atomic.js";
import { examplePayload, MAX_PAYLOAD_BYTES, payloadCounts, payloadDir, payloadLabel, payloadFile, readPayloads, trashStamp, type Payload, type PayloadRequest, type StoredPayload } from "../payloads.js";
import { duplicateNumbers, heldByPayloads, numberHistory, numberPayloads, renumberFile, withNewNumber } from "../sequence.js";
import { containsCredential } from "../redact.js";
import { exampleSecrets } from "../example-secrets.js";
import { CREDENTIAL_HEADERS } from "../runner.js";
import { validate } from "../schemas.js";
import type { Endpoint } from "../types.js";
import { DEFAULT_KEEP_DAYS, deleteHistory, firstRuns, historyDir, normalizeRequest, readHistory, readHistoryHeads, readNumbers, readResponse, requestId } from "../history.js";
import { slugify } from "../workspace.js";
import { olderThanWorkspace } from "../update-notice.js";
import { hashOf, isFormEndpoint } from "./shared.js";
import type { Core } from "./core.js";
import type { DocsEditing } from "./docs.js";

export interface PayloadInput {
  collection: string; endpoint: string; id?: string; base_hash?: string;
  name?: unknown; note?: unknown; tags?: unknown; request?: unknown;
}

const SECRET_NAME = /^(pass(word|wd)?|pwd|passcode|secret|client_?secret|pin|token|access_?token|refresh_?token|api_?key)$/i;
const MASK = "[redacted]";

/**
 * The content id of a stored request. A stored request is one shared, frozen object until its file changes, so the answer is kept with
 * it: working it out means writing the whole request out and hashing it, which is the slow part for a large body.
 */
const contents = new WeakMap<object, Map<boolean, string>>();
function contentOf(request: unknown, form: boolean): string {
  if (!request || typeof request !== "object") return requestId(normalizeRequest(request, form));
  const by = contents.get(request) ?? contents.set(request, new Map()).get(request)!;
  return by.get(form) ?? by.set(form, requestId(normalizeRequest(request, form))).get(form)!;
}
const REQUEST_PARTS = ["path_params", "query", "headers", "body"];

export interface MoveResult { endpoints: number; examples: number; skipped: { collection: string; endpoint: string; reason: string }[] }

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
  constructor(private core: Core, private docs: DocsEditing) {}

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
    this.number();
    return this.listed(collection, endpoint);
  }

  /** The files that share their number with an older payload. */
  private sharing() { return new Set([...duplicateNumbers(this.core.o.workspaceRoot).values()].flatMap((files) => files.slice(1))); }

  /** Numbers what has none, and moves examples out of endpoint files, before anything is read: every payload shown has a number. */
  private number() {
    // An older apistack must not convert files a newer one wrote: it would number and move by its own, older rules. It shows what is
    // there and says to update (apistack info, the MCP reminder).
    if (olderThanWorkspace(this.core.o.workspaceRoot)) return;
    try {
      const n = numberPayloads(this.core.o.workspaceRoot);
      if (n) this.core.audit.write({ type: "payloads_numbered", actor: "system", count: n });
    } catch { /* the folder cannot be written, or another process holds the lock: they show without a number for now */ }
    // Each on its own: a move that fails must not keep history from being numbered.
    try { this.moveFileExamples(); } catch { /* the examples stay in their files */ }
    try { this.numberSent(); } catch { /* as above */ }
  }

  /** Endpoint files whose examples stayed, as they were then: asked again only once the file changes. */
  private stayed = new Map<string, string>();

  /**
   * An example written in an endpoint file has no number, so it becomes a payload by itself. A real-looking password stays in the
   * file, where `apistack info` warns about it, until the person moves it themselves.
   */
  private moveFileExamples() {
    let endpoints = 0;
    for (const c of this.core.ws().collections) {
      for (const e of c.endpoints) {
        if (e.role === "login" || !e.examples?.length || exampleSecrets(e).some((h) => h.startsWith("examples"))) continue;
        const at = { collection: c.meta.name, endpoint: e.id };
        const s = statSync(this.core.endpointFile(at.collection, at.endpoint));
        const key = `${at.collection}/${at.endpoint}`, stamp = `${s.mtimeMs}:${s.size}`;
        if (this.stayed.get(key) === stamp) continue;
        const done = this.moveExamples(at, true);
        if (done.skipped.length) this.stayed.set(key, stamp);
        endpoints += done.endpoints;
      }
    }
    if (endpoints) this.sayMoved(endpoints, {}, "system");   // one notice for the whole pass, not one per endpoint
  }

  private sayMoved(n: number, target: { collection?: string; endpoint?: string }, actor: "human" | "system") {
    this.core.notice("examples.moved", target, `The examples of ${n} endpoint${n === 1 ? "" : "s"} moved from the endpoint files into payloads/. get_endpoint still shows the example. Read an endpoint file again before you edit it.`, undefined, actor);
  }

  /**
   * History gets its numbers here, when it is read, and not while a request runs: a run never waits for the lock or fails over it.
   * An entry with the content of a saved payload is that payload and takes no number of its own.
   */
  private numberSent() {
    const root = this.core.o.workspaceRoot, days = this.keepDays();
    const held = heldByPayloads(root);
    const wanted: { dir: string; hash: string; first: string }[] = [];
    for (const c of this.core.ws().collections) {
      for (const e of c.endpoints) {
        if (e.role === "login") continue;
        const dir = historyDir(root, c.meta.name, e.id);
        if (!existsSync(dir)) continue;
        const numbers = readNumbers(dir);
        const lacking = [...firstRuns(root, c.meta.name, e.id, days)].filter(([h]) => numbers[h] === undefined || held.has(numbers[h]));
        if (!lacking.length) continue;
        const form = isFormEndpoint(e);
        const saved = new Set(readPayloads(root, c.meta.name, e.id).payloads.map((p) => contentOf(p.request, form)));
        for (const [hash, first] of lacking) if (!saved.has(hash)) wanted.push({ dir, hash, first });
      }
    }
    if (wanted.length) numberHistory(root, wanted);
  }

  /** `twice` is worked out once for a request: it reads the number of every payload file. */
  private listed(collection: string, endpoint: string, twice = this.sharing(), ep = this.endpointOf(collection, endpoint), days = this.keepDays(), bodies = true) {
    const login = ep.role === "login";
    const { payloads, problems } = login ? { payloads: [], problems: [] } : readPayloads(this.core.o.workspaceRoot, collection, endpoint);
    const examples = login ? [] : ep.examples ?? [];
    if (login) return { payloads: [], history: [], problems, login, examples, keep_days: days };
    // Two machines can number apart and meet in a merge. The newer payload of a pair is the one to renumber.
    const marked = payloads.map((p) => (twice.has(payloadFile(this.core.o.workspaceRoot, collection, endpoint, p.id)) ? { ...p, duplicate: true } : p));
    return { ...this.withHistory(ep, collection, endpoint, marked, days, bodies), problems, login, examples, keep_days: days };
  }

  /**
   * Everything under a folder, or a whole collection when the folder is empty, endpoint by endpoint. A login endpoint has nothing to
   * show, and an endpoint with nothing is left out.
   */
  humanPayloadScope(collection: string, folder: string) {
    this.number();   // before the workspace is read: it can take examples out of endpoint files
    const c = this.core.ws().collections.find((x) => x.meta.name === collection);
    if (!c) throw new Error(`Unknown collection ${collection}`);
    const f = this.core.cleanFolder(folder);
    const twice = this.sharing(), days = this.keepDays();
    const under = (id: string) => { const g = c.folders[id] ?? ""; return !f || g === f || g.startsWith(f + "/"); };
    const endpoints = c.endpoints.filter((e) => e.role !== "login" && under(e.id)).map((e) => ({ id: e.id, method: e.method, path: e.path, ...this.listed(collection, e.id, twice, e, days) }))
      .filter((e) => e.payloads.length || e.history.length || e.examples.length || e.problems.length);
    return { endpoints, keep_days: days };
  }

  /**
   * Puts each run where the person looks for it: one content is one chip with one number. A saved payload with the content of a
   * history entry carries that entry's runs; the entries no saved payload matches are listed on their own.
   */
  private withHistory(ep: Endpoint, collection: string, endpoint: string, payloads: StoredPayload[], days: number, bodies: boolean) {
    const form = isFormEndpoint(ep);
    const root = this.core.o.workspaceRoot;
    const entries = bodies ? readHistory(root, collection, endpoint, days) : readHistoryHeads(root, collection, endpoint, days).map((e) => ({ ...e, request: {} }));
    const numbers = readNumbers(historyDir(root, collection, endpoint));
    const byId = new Map(entries.map((e) => [e.id, e]));
    const saved = payloads.map((p) => ({ ...p, entry: contentOf(p.request, form) }));
    const taken = new Set(saved.map((p) => p.entry));
    // `entry` says which content a chip is, `uses` when it was sent: the calendar counts each content once a day. The page turns the
    // times into days, in the person's own time zone.
    return {
      payloads: saved.map((p) => ({ ...p, last_run: byId.get(p.entry)?.runs[0], recent: byId.get(p.entry)?.runs.slice(0, 4) ?? [], uses: byId.get(p.entry)?.runs.map((r) => r.at) ?? [] })),
      history: entries.filter((e) => !taken.has(e.id)).map((e) => ({ id: e.id, number: numbers[e.id], request: e.request, last_run: e.runs[0], runs: e.runs.length, recent: e.runs.slice(0, 4), uses: e.runs.map((r) => r.at) })),
    };
  }

  private keepDays() { return this.core.ws().meta.history?.keep_days ?? DEFAULT_KEEP_DAYS; }

  /** The answer to the latest run of one request. Fetched when a payload is opened, not with the list: a list holds hundreds. For the page only. */
  humanHistoryResponse(collection: string, endpoint: string, id: string) {
    this.endpointOf(collection, endpoint);
    return { response: readResponse(this.core.o.workspaceRoot, collection, endpoint, id) ?? null };
  }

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
    this.number();
    const twice = this.sharing(), days = this.keepDays();
    const out: Record<string, { kind: string; number?: number; example?: boolean; name?: string; at?: string; content: string; uses: string[] }[]> = {};
    for (const c of this.core.ws().collections) {
      for (const e of c.endpoints) {
        if (e.role === "login") continue;
        const d = this.listed(c.meta.name, e.id, twice, e, days, false) as { payloads: (StoredPayload & { entry: string; uses: string[] })[]; history: { id: string; number?: number; last_run: { at: string }; uses: string[] }[]; examples: unknown[] };
        const chips = [
          ...d.payloads.map((p) => ({ kind: "saved", number: p.number, example: p.example, name: payloadLabel(p), content: p.entry, uses: p.uses })),
          ...d.history.map((h) => ({ kind: "history", number: h.number, at: h.last_run.at, content: h.id, uses: h.uses })),
          ...d.examples.map((_, i) => ({ kind: "example", name: d.examples.length > 1 ? `Example ${i + 1}` : "Example", content: `example:${i}`, uses: [] })),
        ];
        if (chips.length) out[`${c.meta.name}/${e.id}`] = chips;
      }
    }
    return out;
  }

  agentListPayloads(collection: string, endpoint: string) {
    this.writable(collection, endpoint);
    this.number();
    const { payloads, problems } = readPayloads(this.core.o.workspaceRoot, collection, endpoint);
    return { payloads: payloads.map((p) => ({ id: p.id, number: p.number, name: p.name, example: p.example, note: p.note, tags: p.tags, saved_by: p.saved_by, updated_at: p.updated_at })), problems };
  }

  /** By file id within an endpoint, or by number alone: "#42" is enough to find it. */
  agentGetPayload(collection: string, endpoint: string, id: string, number?: number) {
    this.number();
    if (!id && number !== undefined) ({ collection, endpoint, id } = this.byNumber(number));
    const ep = this.writable(collection, endpoint);
    const p = this.find(collection, endpoint, id);
    return { ...p, collection, endpoint, request: maskForAgent(p.request, secretNames(ep)) as PayloadRequest };
  }

  private byNumber(number: number): { collection: string; endpoint: string; id: string } {
    const root = this.core.o.workspaceRoot;
    const found = Object.keys(payloadCounts(root)).flatMap((key) => {
      const [collection, endpoint] = key.split("/");
      return readPayloads(root, collection, endpoint).payloads.filter((x) => x.number === number).map((p) => ({ collection, endpoint, id: p.id }));
    });
    // Better no answer than the wrong payload: a number is there to say which one is meant.
    if (found.length > 1) throw new Error(`#${number} is held by ${found.length} payloads. Ask the person to Renumber one in Payloads.`);
    // The same words for a history entry and for a number nobody has: an AI is told nothing about history.
    if (!found.length) throw new Error(`No saved payload has the number #${number}. History entries have numbers too, but an AI is never shown them: ask the person to save it as a payload.`);
    return found[0];
  }

  humanRenumberPayload(collection: string, endpoint: string, id: string): { number: number } {
    this.writable(collection, endpoint);
    this.find(collection, endpoint, id);
    const number = renumberFile(this.core.o.workspaceRoot, payloadFile(this.core.o.workspaceRoot, collection, endpoint, id));
    this.core.audit.write({ type: "payload_saved", actor: "human", collection, endpoint, payload: id });
    return { number };
  }

  /**
   * The saved payloads of one endpoint, for API Docs to name the one on screen. History is left out on purpose: hundreds of large
   * requests would be read, sent and compared. It only numbers payload files, and leaves endpoint files alone: the page that asks may
   * be about to edit one.
   */
  humanPayloadMarks(collection: string, endpoint: string) {
    this.writable(collection, endpoint);
    if (!olderThanWorkspace(this.core.o.workspaceRoot)) try { numberPayloads(this.core.o.workspaceRoot); } catch { /* shown without a number until the next read */ }
    const { payloads } = readPayloads(this.core.o.workspaceRoot, collection, endpoint);
    return { payloads: payloads.map((p) => ({ id: p.id, number: p.number, example: p.example, request: p.request })) };
  }

  /** Which saved payload already has this content, and which one is the example: asked before API Docs saves the request on screen. */
  humanMatchPayload(collection: string, endpoint: string, request: unknown): { saved?: { id: string; number?: number }; example?: { id: string; number?: number } } {
    const form = isFormEndpoint(this.writable(collection, endpoint));
    this.number();
    const { payloads } = readPayloads(this.core.o.workspaceRoot, collection, endpoint);
    const wanted = requestId(normalizeRequest(request, form)), same = payloads.filter((p) => contentOf(p.request, form) === wanted);
    const brief = (p?: StoredPayload) => p && { id: p.id, number: p.number };
    return { saved: brief(same.find((p) => p.example) ?? same[0]), example: brief(payloads.find((p) => p.example)) };
  }

  humanSavePayload(input: PayloadInput) { return this.save(input, "human"); }

  agentSavePayload(input: PayloadInput) {
    const req = (input.request ?? {}) as PayloadRequest;
    if (containsCredential(input.request) || containsCredential(input.name) || containsCredential(input.note) || containsCredential(input.tags)) throw new Error("The payload looks like it contains a credential. Remove it: a person adds secrets in the tool.");
    if (JSON.stringify(req).includes(MASK)) throw new Error(`The payload holds ${MASK}, the mask you were shown for a secret field. Leave that field out, or ask the person to edit this payload.`);
    return this.save(input, "ai");
  }

  private save(input: PayloadInput, actor: "human" | "ai", auto = false): { id: string; hash: string; number: number } {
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
    const name = String(input.name ?? old?.name ?? "").trim();   // empty takes the name off: it then shows as its number
    const note = String(input.note ?? old?.note ?? "").trim();
    const tags = (input.tags ?? old?.tags ?? []) as string[];
    const id = old?.id ?? `${slugify(name).slice(0, 40).replace(/-+$/, "") || "payload"}-${randomBytes(3).toString("hex")}`;
    const data: Payload = {
      schema_version: 1, id, number: old?.number ?? 1, ...(name ? { name } : {}), ...(note ? { note } : {}), ...(Array.isArray(tags) && !tags.length ? {} : { tags }),
      saved_by: old?.saved_by ?? actor, ...(old?.example ? { example: true } : {}), created_at: old?.created_at ?? now, updated_at: now, request,
    };
    const problems = validate("payload", data);
    if (problems.length) throw new Error(problems.join("; "));
    const store = () => {
      const text = stringify(data, { aliasDuplicateObjects: false });
      if (text.length > MAX_PAYLOAD_BYTES) throw new Error(`A payload can be at most ${MAX_PAYLOAD_BYTES / 1024} KB.`);
      mkdirSync(payloadDir(root, collection, endpoint), { recursive: true });
      writeAtomic(payloadFile(root, collection, endpoint, id), text, "utf8");
      return text;
    };
    // Taken only once the payload is known to be good, and never from the input: nobody chooses a number.
    const text = old?.number !== undefined ? store()
      : withNewNumber(root, old || actor === "ai" || auto ? undefined : this.sentNumber(ep, collection, endpoint, request), (n) => { data.number = n; return store(); });
    this.core.audit.write({ type: old ? "payload_saved" : "payload_created", actor: auto ? "system" : actor === "ai" ? "agent" : "human", collection, endpoint, payload: id });
    return { id, hash: hashOf(text), number: data.number! };
  }

  /**
   * The number of the history entry a new payload is made from, so saving from history keeps it. A copy of a saved payload is another
   * payload and takes a new one. For a person only: for an AI it would tell which requests are in history.
   */
  private sentNumber(ep: Endpoint, collection: string, endpoint: string, request: PayloadRequest): number | undefined {
    const root = this.core.o.workspaceRoot, form = isFormEndpoint(ep);
    const hash = requestId(normalizeRequest(request, form));
    if (readPayloads(root, collection, endpoint).payloads.some((p) => requestId(normalizeRequest(p.request, form)) === hash)) return undefined;
    return readNumbers(historyDir(root, collection, endpoint))[hash];
  }

  private write(collection: string, endpoint: string, p: StoredPayload, example: boolean, actor: "human" | "system" = "human") {
    const { hash: _, example: __, request, created_at, updated_at, ...head } = p;
    const data: Payload = { ...head, ...(example ? { example: true } : {}), created_at, updated_at, request };
    writeAtomic(payloadFile(this.core.o.workspaceRoot, collection, endpoint, p.id), stringify(data, { aliasDuplicateObjects: false }), "utf8");
    this.core.audit.write({ type: "payload_saved", actor, collection, endpoint, payload: p.id });
  }

  /** Marks one payload as the endpoint's example (or takes the mark off). Only the mark changes: the date a payload was edited stays. */
  humanSetExample(collection: string, endpoint: string, id: string, on: boolean): { ok: true } {
    this.writable(collection, endpoint);
    this.markExample(collection, endpoint, id, on, "human");
    return { ok: true };
  }

  private markExample(collection: string, endpoint: string, id: string, on: boolean, actor: "human" | "system") {
    const target = this.find(collection, endpoint, id);
    for (const p of readPayloads(this.core.o.workspaceRoot, collection, endpoint).payloads) {
      const want = on && p.id === target.id;
      if (p.id === target.id ? !!p.example !== want : on && p.example) this.write(collection, endpoint, p, want, actor);
    }
  }

  /** The stored example, as the docs (a person) or get_endpoint (an AI, secret fields blanked) show it in place of the file's. */
  exampleRequest(collection: string, endpoint: string, forAgent: boolean): { id: string; name: string; request: PayloadRequest } | undefined {
    const ep = this.core.ws().collections.find((c) => c.meta.name === collection)?.endpoints.find((x) => x.id === endpoint);
    if (!ep || ep.role === "login") return undefined;
    const p = examplePayload(this.core.o.workspaceRoot, collection, endpoint);
    return p && { id: p.id, name: payloadLabel(p), request: forAgent ? (maskForAgent(p.request, secretNames(ep)) as PayloadRequest) : p.request };
  }

  /** Why an example written in an endpoint file cannot become a payload, if it cannot. */
  private unmovable(example: object): string | undefined {
    const keys = Object.keys(example);
    const other = keys.find((k) => !REQUEST_PARTS.includes(k));
    if (other || !keys.length) return `an example is not a request: it needs only ${REQUEST_PARTS.join(", ")}${other ? `, and has "${other}"` : ""}`;
    const data = { schema_version: 1, id: "x", name: "x", saved_by: "human", created_at: new Date().toISOString(), updated_at: new Date().toISOString(), request: example };
    const problems = validate("payload", data);
    if (problems.length) return problems.join("; ");
    const header = Object.keys((example as PayloadRequest).headers ?? {}).find((k) => CREDENTIAL_HEADERS.test(k));
    if (header) return `it sends the credential header ${header}, which a payload cannot hold`;
    return JSON.stringify(example).length > MAX_PAYLOAD_BYTES - 2048 ? "an example is too large for a payload" : undefined;
  }

  /**
   * Moves the examples written in endpoint files into payloads and takes them out of the files, comments and everything else kept.
   * The first becomes the example unless the endpoint already has one; one that a payload already holds is only taken out of the file.
   * Login endpoints keep theirs: they have no payloads. An endpoint that cannot be moved whole is left as it is and reported.
   * `dry_run` only counts. `auto` is apistack doing it on its own.
   */
  humanMoveExamples(o: { collection?: string; endpoint?: string; dry_run?: boolean }): MoveResult {
    return this.moveExamples(o, false);
  }

  private moveExamples(o: { collection?: string; endpoint?: string; dry_run?: boolean }, auto: boolean): MoveResult {
    const out: MoveResult = { endpoints: 0, examples: 0, skipped: [] };
    const root = this.core.o.workspaceRoot, by = auto ? "system" : "human";
    for (const c of this.core.ws().collections) {
      if (o.collection && c.meta.name !== o.collection) continue;
      for (const e of c.endpoints) {
        if ((o.endpoint && e.id !== o.endpoint) || e.role === "login" || !e.examples?.length) continue;
        const at = { collection: c.meta.name, endpoint: e.id };
        const skip = (reason: string) => out.skipped.push({ ...at, reason });
        const reason = e.examples.map((x) => this.unmovable(x)).find(Boolean);
        if (reason) { skip(reason); continue; }
        if (!o.dry_run) {
          const form = isFormEndpoint(e);
          const contentOf = (r: unknown) => requestId(normalizeRequest(r, form));
          const made: string[] = [], ids: string[] = [];
          const had = !!examplePayload(root, at.collection, at.endpoint);
          const undo = () => { for (const id of made) unlinkSync(payloadFile(root, at.collection, at.endpoint, id)); };
          try {
            this.docs.examplesCut(at.collection, at.endpoint);   // asked first, so no number is spent on a file that cannot be cut
            const known = new Map(readPayloads(root, at.collection, at.endpoint).payloads.map((p) => [contentOf(p.request), p.id]));
            e.examples.forEach((request, i) => {
              const content = contentOf(request);
              let id = known.get(content);
              if (!id) {
                id = this.save({ ...at, name: e.examples!.length > 1 ? `Example ${i + 1}` : "Example", request }, "human", auto).id;
                made.push(id); known.set(content, id);
              }
              ids.push(id);
            });
            this.docs.dropExamples(at.collection, at.endpoint, by);
          } catch (err) { undo(); skip((err as Error).message); continue; }
          if (!had) this.markExample(at.collection, at.endpoint, ids[0], true, by);
        }
        out.endpoints++; out.examples += e.examples.length;
      }
    }
    if (!auto && !o.dry_run && out.endpoints) this.sayMoved(out.endpoints, { ...(o.collection ? { collection: o.collection } : {}), ...(o.endpoint ? { endpoint: o.endpoint } : {}) }, "human");
    return out;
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
    return { trashed: dest };
  }
}
