import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { isMap, parse, parseDocument, stringify } from "yaml";
import { validate } from "../schemas.js";
import type { Endpoint } from "../types.js";
import { writeAtomic } from "../atomic.js";
import { trashPayloads } from "../payloads.js";
import { ENDPOINT_ID, hashOf } from "./shared.js";
import type { Core } from "./core.js";

/** Editing endpoints and folders on the person's behalf. */
export class DocsEditing {
  constructor(private core: Core) {}

  /** Creates an empty folder so the human can set one up before anything is in it. */
  humanCreateFolder(collection: string, folder: string): { folder: string } {
    if (!existsSync(join(this.core.collectionDir(collection), "collection.yaml"))) throw new Error(`Unknown collection ${collection}`);
    const f = this.core.cleanFolder(folder);
    if (!f) throw new Error("Give the folder a name.");
    const dir = this.core.folderDir(collection, f);
    if (existsSync(dir)) throw new Error(`Folder ${f} already exists`);
    mkdirSync(dir, { recursive: true });
    this.core.audit.write({ type: "folder_created", actor: "human", collection, folder: f });
    return { folder: f };
  }


  /**
   * Deletes a folder. Without `withEndpoints` only an empty one goes. With it, every endpoint inside (any depth) is copied to
   * <workspace>/.trash first and then removed, all or nothing: it is refused up front when a login profile or a flow uses one of them, or when the
   * folder holds anything that is not an endpoint file (a note, a dot-folder, a link), so nothing is ever lost silently.
   */
  humanDeleteFolder(collection: string, folder: string, withEndpoints = false): { endpoints: number; folders: number } {
    const f = this.core.cleanFolder(folder);
    if (!f) throw new Error("Give the folder a name.");
    const dir = this.core.folderDir(collection, f);
    if (!existsSync(dir)) throw new Error(`Unknown folder ${f}`);
    if (!withEndpoints) {
      if (readdirSync(dir).length) throw new Error(`Folder ${f} is not empty. Delete it with its endpoints, or move them out first.`);
      rmdirSync(dir);
      this.core.audit.write({ type: "folder_deleted", actor: "human", collection, folder: f });
      return { endpoints: 0, folders: 1 };
    }
    // Inventory: every entry must be an endpoint file or a plain folder.
    const files: string[] = [], dirs: string[] = [dir];
    const scan = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n), st = lstatSync(p);
        if (st.isSymbolicLink() || n.startsWith(".")) throw new Error(`Folder ${f} holds ${n}, which is not an endpoint. Remove it by hand first.`);
        if (st.isDirectory()) { dirs.push(p); scan(p); }
        else if (/\.ya?ml$/.test(n)) files.push(p);
        else throw new Error(`Folder ${f} holds ${n}, which is not an endpoint file. Move or remove it by hand first.`);
      }
    };
    scan(dir);
    const w = this.core.ws();
    const c = w.collections.find((x) => x.meta.name === collection);
    const inside = (c?.endpoints ?? []).filter((e) => { const g = c!.folders[e.id] ?? ""; return g === f || g.startsWith(f + "/"); });
    // The confirmation lists the endpoints that load. A file that does not load, or repeats an id, would be trashed without being listed, so stop.
    const loadedIds = new Set(inside.map((e) => e.id)), seenIds = new Set<string>();
    for (const p of files) {
      let fid: string | undefined; try { fid = (parse(readFileSync(p, "utf8")) as { id?: string })?.id; } catch { /* does not parse */ }
      if (!fid || !loadedIds.has(fid) || seenIds.has(fid)) throw new Error(`${relative(dir, p).split(sep).join("/")} in ${f} does not load as an endpoint (see apistack info), or repeats an id. Fix or remove it first. Nothing was deleted.`);
      seenIds.add(fid);
    }
    for (const e of inside) {
      const profile = Object.entries(c?.meta.auth_profiles ?? {}).find(([, p]) => p.login_endpoint === e.id);
      if (profile) throw new Error(`Auth profile ${profile[0]} logs in through ${e.id}, which is in this folder. Change or remove that profile first. Nothing was deleted.`);
      const flow = w.flows.find((fl) => fl.steps.some((st) => st.endpoint === `${collection}/${e.id}`));
      if (flow) throw new Error(`Flow ${flow.id} uses ${e.id}, which is in this folder. Remove the step first. Nothing was deleted.`);
    }
    // Copy everything to .trash first; only when all copies are written is anything removed.
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const trash = join(this.core.o.workspaceRoot, ".trash", collection, ...f.split("/"));
    for (const p of files) {
      const rel = relative(dir, p).split(sep);
      const dest = join(trash, ...rel.slice(0, -1), `${basename(p).replace(/\.ya?ml$/, "")}.${stamp}.yaml`);
      mkdirSync(dirname(dest), { recursive: true });
      writeAtomic(dest, readFileSync(p, "utf8"), "utf8");
    }
    for (const e of inside) trashPayloads(this.core.o.workspaceRoot, collection, e.id);
    for (const p of files) unlinkSync(p);
    for (const d of dirs.sort((a, b) => b.length - a.length)) rmdirSync(d);
    this.core.audit.write({ type: "folder_deleted", actor: "human", collection, folder: f, endpoints: files.length, with_endpoints: true });
    if (files.length) this.core.notice("folder.removed", { collection }, `Human deleted folder ${f} with ${files.length} endpoint(s) (${inside.map((e) => e.id).join(", ")}). The files are in .trash.`);
    return { endpoints: files.length, folders: dirs.length };
  }


  /** Moves an endpoint to another folder (or "" for the top). The id does not change, so flows, runs and logins keep pointing at it. */
  humanMoveEndpoint(collection: string, id: string, folder: string, baseHash: string): { folder: string } {
    const file = this.core.endpointFile(collection, id);
    const text = readFileSync(file, "utf8");
    if (hashOf(text) !== baseHash) throw new Error("The file changed on disk since you opened it. Reload and try again.");
    const f = this.core.cleanFolder(folder);
    const dir = this.core.folderDir(collection, f);
    const dest = join(dir, basename(file));
    if (dest === file) return { folder: f };
    if (existsSync(dest)) throw new Error(`${f || "the top level"} already has a file named ${basename(file)}`);
    mkdirSync(dir, { recursive: true });
    renameSync(file, dest);
    this.core.audit.write({ type: "endpoint_moved", actor: "human", collection, endpoint: id, folder: f });
    this.core.notice("endpoint.moved", { collection, endpoint: id }, `Human moved ${collection}/${id} to ${f || "the top level"}.`);
    return { folder: f };
  }


  /** Raw file text and a hash of it. The hash travels with an edit so a save over a newer file is refused. */
  endpointSource(collection: string, id: string): { yaml: string; hash: string } {
    const yaml = readFileSync(this.core.endpointFile(collection, id), "utf8");
    return { yaml, hash: hashOf(yaml) };
  }


  humanSaveEndpoint(collection: string, endpoint: unknown, baseHash: string): { hash: string; problems: string[] } {
    const file = this.core.endpointFile(collection, (endpoint as { id?: string })?.id ?? "");
    const current = readFileSync(file, "utf8");
    if (hashOf(current) !== baseHash) throw new Error("The file changed on disk since you opened it (the agent may have edited it). Reload and apply your change again.");
    const problems = validate("endpoint", endpoint);
    if (problems.length) return { hash: baseHash, problems };
    this.core.noLoginSecrets(endpoint);
    const next = stringify(endpoint, { aliasDuplicateObjects: false });
    writeAtomic(file, next, "utf8");
    const ep = endpoint as Endpoint;
    this.core.audit.write({ type: "endpoint_saved", actor: "human", collection, endpoint: ep.id });
    this.core.notice("endpoint.edited", { collection, endpoint: ep.id }, `Human edited ${collection}/${ep.id} in the UI.`);
    return { hash: hashOf(next), problems: [] };
  }


  /**
   * Changes only the top-level keys named in `patch` (null removes one). Everything else in the file, comments
   * included, stays as it was. The id and schema_version cannot be touched here.
   */
  humanPatchEndpoint(collection: string, id: string, patch: Record<string, unknown>, baseHash: string): { hash: string; problems: string[]; changed: string[] } {
    const file = this.core.endpointFile(collection, id);
    const text = readFileSync(file, "utf8");
    if (hashOf(text) !== baseHash) throw new Error("The file changed on disk since you opened it (the agent may have edited it). Reload and apply your change again.");
    const doc = parseDocument(text);
    const current = (doc.toJS() ?? {}) as Record<string, unknown>;
    const changed: string[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (k === "id" || k === "schema_version") throw new Error(`${k} cannot be changed here`);
      if (v === null) { if (k in current) { doc.delete(k); changed.push(k); } continue; }
      if (JSON.stringify(current[k]) === JSON.stringify(v)) continue;
      doc.set(k, doc.createNode(v, { aliasDuplicateObjects: false }));
      changed.push(k);
    }
    if (!changed.length) return { hash: baseHash, problems: [], changed };
    const problems = validate("endpoint", doc.toJS());
    if (problems.length) return { hash: baseHash, problems, changed: [] };
    this.core.noLoginSecrets(doc.toJS());
    const next = doc.toString();
    writeAtomic(file, next, "utf8");
    this.core.audit.write({ type: "endpoint_saved", actor: "human", collection, endpoint: id, keys: changed.join(",") });
    this.core.notice("endpoint.edited", { collection, endpoint: id }, `Human edited ${collection}/${id} in the UI (${changed.join(", ")}).`);
    return { hash: hashOf(next), problems: [], changed };
  }


  /**
   * Cuts the `examples` block out of an endpoint file and leaves every other byte as it was (rewriting the document would reflow it).
   * Comments above the block and after it stay. Throws when the cut would not give the same file minus that key.
   */
  dropExamples(collection: string, id: string, actor: "human" | "system" = "human"): void {
    const { file, next } = this.examplesCut(collection, id);
    writeAtomic(file, next, "utf8");
    this.core.audit.write({ type: "endpoint_saved", actor, collection, endpoint: id, keys: "examples" });
  }

  /** The file as it would be without its examples; throws when they cannot be cut out. Writes nothing, so it can be asked first. */
  examplesCut(collection: string, id: string): { file: string; next: string } {
    const file = this.core.endpointFile(collection, id);
    const text = readFileSync(file, "utf8");
    const doc = parseDocument(text);
    const pair = isMap(doc.contents) ? doc.contents.items.find((p) => String(p.key) === "examples") : undefined;
    const from = (pair?.key as { range?: number[] } | undefined)?.range?.[0], to = (pair?.value as { range?: number[] } | undefined)?.range?.[2];
    const start = from === undefined ? -1 : text.lastIndexOf("\n", from) + 1;
    if (from === undefined || to === undefined || text.slice(start, from).trim()) throw new Error("the examples block could not be cut out of the file: move it by hand");
    const lines = text.slice(start, to).match(/[^\n]*\n|[^\n]+$/g) ?? [];
    let keep = "";
    while (lines.length > 1 && /^(#.*)?\r?\n?$/.test(lines.at(-1)!)) keep = lines.pop() + keep;
    const next = text.slice(0, start) + keep + text.slice(to);
    const { examples: _, ...rest } = doc.toJS() as Record<string, unknown>;
    if (JSON.stringify(parse(next)) !== JSON.stringify(rest) || validate("endpoint", rest).length) throw new Error("the examples block could not be cut out of the file: move it by hand");
    return { file, next };
  }


  /**
   * Creates an endpoint file. `body` picks a starter body (none, JSON, multipart or urlencoded); `login` makes a login endpoint with
   * username and password fields and, when asked, wires it as the collection's login profile. Built here and validated, never taken as a raw object from the page.
   */
  humanCreateEndpoint(collection: string, input: {
    id: string; method: Endpoint["method"]; path: string; summary?: string;
    body?: "none" | "json" | "multipart" | "urlencoded"; login?: boolean; no_prefix?: boolean; wire_login?: boolean; folder?: string;
  }): { id: string; wired?: string } {
    const folder = this.core.cleanFolder(input.folder);
    const dir = this.core.folderDir(collection, folder);
    if (!existsSync(join(this.core.collectionDir(collection), "collection.yaml"))) throw new Error(`Unknown collection ${collection}`);
    const kind = input.body ?? (input.login ? "json" : "none");
    const ep: Endpoint = {
      schema_version: 1, id: input.id, method: input.method, path: input.path, ...(input.summary ? { summary: input.summary } : {}),
      status: "draft", requires_human: true, safety: input.method === "GET" || input.method === "HEAD" ? "read" : "write",
    };
    if (input.no_prefix) ep.base_path = "";
    if (kind !== "none") {
      const type = { json: "application/json", multipart: "multipart/form-data", urlencoded: "application/x-www-form-urlencoded" }[kind];
      if (!type) throw new Error("Unknown body type");
      // A form API usually capitalises its field names; JSON ones are usually lower case. Either way the human edits them next.
      const [u, pw] = kind === "json" ? ["username", "password"] : ["Username", "Password"];
      const schema = input.login
        ? { type: "object", required: [u, pw], properties: { [u]: { type: "string" }, [pw]: { type: "string", format: "password" } } }
        : { type: "object", properties: {} };
      ep.request = { body: { content_type: type, schema } };
    }
    if (input.login) {
      ep.role = "login"; ep.auth = { none: true };
      ep.responses = { "200": { description: "Logged in. The token is in the response body.", schema: { type: "object", properties: { access_token: { type: "string" } } } } };
    }
    const problems = validate("endpoint", ep);
    if (problems.length) throw new Error(problems.join("; "));
    if (!ENDPOINT_ID.test(input.id)) throw new Error("Invalid endpoint id");
    const file = join(dir, `${input.id}.yaml`);
    // Ids are unique across the whole collection, whichever folder a file sits in.
    if (this.core.ws().collections.find((c) => c.meta.name === collection)?.endpoints.some((e) => e.id === input.id) || existsSync(file)) throw new Error(`Endpoint ${input.id} already exists`);
    mkdirSync(dir, { recursive: true });
    writeAtomic(file, stringify(ep, { aliasDuplicateObjects: false }), "utf8");
    this.core.audit.write({ type: "endpoint_created", actor: "human", collection, endpoint: input.id, ...(input.login ? { login: true } : {}) });
    this.core.notice("endpoint.added", { collection, endpoint: input.id }, `Human added ${input.method} ${input.path} as ${collection}/${input.id}. It needs documentation.`);
    const wired = input.login && input.wire_login ? this.wireLoginProfile(collection, input.id) : undefined;
    return { id: input.id, ...(wired ? { wired } : {}) };
  }


  /** Adds an auth profile that logs in through this endpoint, only if the collection has none yet. Returns the profile name it added. */
  private wireLoginProfile(collection: string, endpointId: string): string | undefined {
    const file = join(this.core.collectionDir(collection), "collection.yaml");
    const doc = parseDocument(readFileSync(file, "utf8"));
    const existing = (doc.toJS() as { auth_profiles?: Record<string, unknown> }).auth_profiles ?? {};
    if (Object.keys(existing).length) return undefined;   // never replace a login the human already set up
    doc.setIn(["auth_profiles", "default"], doc.createNode({
      type: "login_endpoint", login_endpoint: endpointId,
      token_extract: { from: "body", path: "$.access_token" }, apply: { in: "header", name: "Authorization", prefix: "Bearer " },
    }));
    if (!doc.has("default_auth_profile")) doc.set("default_auth_profile", "default");
    const problems = validate("collection", doc.toJS());
    if (problems.length) throw new Error(problems.join("; "));
    writeAtomic(file, doc.toString(), "utf8");
    this.core.audit.write({ type: "auth_profile_added", actor: "human", collection, profile: "default" });
    return "default";
  }


  /**
   * Removes an endpoint by moving its file to <workspace>/.trash, so it can be put back by hand. Refused while a login profile or a flow
   * uses it. Run history, learned data and stored logins are not touched.
   */
  humanDeleteEndpoint(collection: string, id: string, baseHash: string): { trashed: string } {
    const file = this.core.endpointFile(collection, id);
    const text = readFileSync(file, "utf8");
    if (hashOf(text) !== baseHash) throw new Error("The file changed on disk since you opened it. Reload and try again.");
    const w = this.core.ws();
    const c = w.collections.find((x) => x.meta.name === collection);
    const profile = Object.entries(c?.meta.auth_profiles ?? {}).find(([, p]) => p.login_endpoint === id);
    if (profile) throw new Error(`Auth profile ${profile[0]} logs in through this endpoint. Change or remove that profile first (Edit collection details).`);
    const flow = w.flows.find((f) => f.steps.some((s) => s.endpoint === `${collection}/${id}`));
    if (flow) throw new Error(`Flow ${flow.id} uses this endpoint. Remove the step first.`);
    const trash = join(this.core.o.workspaceRoot, ".trash", collection);
    mkdirSync(trash, { recursive: true });
    const dest = join(trash, `${id}.${new Date().toISOString().replace(/[:.]/g, "-")}.yaml`);
    writeAtomic(dest, text, "utf8");
    trashPayloads(this.core.o.workspaceRoot, collection, id);
    unlinkSync(file);
    this.core.audit.write({ type: "endpoint_deleted", actor: "human", collection, endpoint: id });
    this.core.notice("endpoint.removed", { collection, endpoint: id }, `Human deleted ${collection}/${id}. Its file is in .trash.`);
    return { trashed: dest };
  }
}
