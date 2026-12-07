import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parse, stringify } from "yaml";
import { validate } from "./schemas.js";
import { loadWorkspace, slugify, walkEndpoints } from "./workspace.js";
import { writeAtomic } from "./atomic.js";

/**
 * `apistack import openapi`: turn an OpenAPI 3.x document into draft endpoint files.
 * Every component schema becomes one file in collections/<name>/schemas/ and operations point at it with $ref, so a big API stays small.
 * Nothing is sent anywhere: the document is only read. Everything imported is a draft that needs a human (requires_human: true), and safety is only a guess
 * from the method and the words in the path (provenance.confidence: low), leaning to the more dangerous reading when unsure.
 */
export interface ImportOptions {
  collection: string;
  byTag?: boolean;
  overwrite?: boolean;
  dryRun?: boolean;
  /** Where the text came from, only for the saved copy's name and the endpoint's provenance. */
  sourceName: string;
}
export interface ImportReport {
  collection: string;
  collectionCreated: boolean;
  created: string[];
  overwritten: string[];
  skipped: { id: string; why: string }[];
  schemas: string[];
  notes: string[];
  source: string;
  problems: string[];
}

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const METHODS = ["get", "put", "post", "delete", "patch", "head", "options"] as const;
const DANGER = /\b(delete|remove|destroy|purge|drop|revoke|terminate|truncate|wipe|erase|reset|cancel|disable|deactivate)\b/i;
const PROTECTED_MARKS = ["human_verified", "do_not_modify"];

const canonJson = (v: unknown): string => Array.isArray(v) ? "[" + v.map(canonJson).join(",") + "]" : isObj(v) ? "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonJson(v[k])).join(",") + "}" : JSON.stringify(v) ?? "null";

const READ_VERBS = ["get", "list", "open", "search", "export", "compare", "template", "templates", "count", "find", "query", "check", "validate", "preview", "lookup", "fetch", "read", "view", "show", "download", "summary", "status", "exists", "info", "details", "describe", "select", "filter", "calculate", "verify", "history"];
const WRITE_VERBS = ["create", "update", "add", "copy", "set", "setup", "force", "lock", "unlock", "save", "import", "upload", "start", "stop", "run", "send", "approve", "reject", "assign", "merge", "move", "rename", "sync", "forcesync", "post", "put", "patch", "insert", "edit", "enable", "apply", "submit", "publish", "restore", "generate", "login", "logout", "execute"];
const DESTRUCTIVE_VERBS = ["delete", "remove", "destroy", "purge", "drop", "revoke", "terminate", "truncate", "wipe", "erase", "reset", "cancel", "disable", "deactivate", "clear"];
const words = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
/** The verb a token starts with ("getdata" is get), longest match first, so "forcesync" is not read as "for". */
const verbOf = (t: string, list: string[]) => [...list].sort((a, b) => b.length - a.length).find((v) => t === v || (t.startsWith(v) && t.length > v.length));

/**
 * A guess, never a fact: from the method and the verb in the last path segment (then in the operationId). A destructive verb anywhere wins, then a
 * read verb on a POST (a search that takes a body is still a read), then write. Anything unclear is write, the more dangerous of the two it could be.
 */
export function inferSafety(method: string, path: string, opId: string, summary: string): "read" | "write" | "destructive" {
  const m = method.toUpperCase();
  const segs = path.split("/").filter((x) => x && !x.startsWith("{"));
  const all = [...segs.flatMap(words), ...words(opId), ...words(summary.split(/\s+/).slice(0, 3).join(" "))];
  if (m === "DELETE" || all.some((t) => DESTRUCTIVE_VERBS.includes(t))) return "destructive";
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return "read";
  const lastWords = [...words(segs[segs.length - 1] ?? ""), ...words(opId)];
  for (const t of lastWords) { if (verbOf(t, DESTRUCTIVE_VERBS)) return "destructive"; }
  for (const t of lastWords) { const w = verbOf(t, WRITE_VERBS), r = verbOf(t, READ_VERBS); if (w && (!r || w.length >= r.length)) return "write"; if (r) return m === "POST" ? "read" : "write"; if (t === "get" || t === "list") return "read"; }
  return "write";
}

/** well/create -> well.create. Path parameters are dropped; a leading api and version segment (/api/v4) is not part of the name. */
function idFromPath(path: string, stripPrefix: boolean): string {
  let segs = path.split("/").filter((x) => x && !/^\{.*\}$/.test(x));
  if (stripPrefix) while (segs.length > 1 && /^(api|v\d+(\.\d+)?)$/i.test(segs[0])) segs = segs.slice(1);
  return segs.map((x) => slugify(x)).filter(Boolean).join(".");
}

const LOGIN_SEG = /^(login|signin|sign-in|authenticate|token|logon)$/i;
const isLoginOp = (method: string, path: string) => method === "post" && path.split("/").filter(Boolean).slice(-1).some((x) => LOGIN_SEG.test(x));

export function importOpenapi(root: string, text: string, o: ImportOptions): ImportReport {
  let doc: Obj;
  try { doc = parse(text); } catch (e) { throw new Error(`Not JSON or YAML: ${(e as Error).message.split("\n")[0]}`); }
  if (!isObj(doc)) throw new Error("Not an OpenAPI document (expected an object).");
  if (doc.swagger) throw new Error(`This is Swagger ${doc.swagger}. Only OpenAPI 3.x is supported for now; convert it first (for example with swagger2openapi).`);
  if (typeof doc.openapi !== "string" || !doc.openapi.startsWith("3.")) throw new Error("Not an OpenAPI 3.x document (no `openapi: 3.x` field).");
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(o.collection)) throw new Error("--collection must be lowercase letters, digits, - and _ (it is the folder name).");
  if (!isObj(doc.paths)) throw new Error("The document has no paths.");

  const notes: string[] = [];
  const colDir = join(root, "collections", o.collection);
  const colFile = join(colDir, "collection.yaml");
  const collectionCreated = !existsSync(colFile);
  const colMeta: Obj = collectionCreated ? { schema_version: 1, name: o.collection } : (parse(readFileSync(colFile, "utf8")) as Obj);
  if (collectionCreated) {
    if (typeof doc.info?.title === "string") colMeta.title = doc.info.title.slice(0, 80);
    if (typeof doc.info?.description === "string") colMeta.description = doc.info.description.split("\n")[0].slice(0, 200);
  }
  const basePath: string = typeof colMeta.base_path === "string" ? colMeta.base_path : "";
  const serverUrl = Array.isArray(doc.servers) && typeof doc.servers[0]?.url === "string" ? doc.servers[0].url : "";
  const serverPath = serverUrl.replace(/^[a-z]+:\/\/[^/]*/i, "").replace(/\/+$/, "");
  if (serverPath && !basePath) notes.push(`The spec's server path is "${serverPath}". Paths were imported without it; set base_path: ${serverPath} on the collection if requests need it.`);

  // ---- component schemas -> schemas/<name>.json ----
  const comps: Obj = isObj(doc.components?.schemas) ? doc.components.schemas : {};
  const fileOf = new Map<string, string>(), used = new Set<string>();
  for (const name of Object.keys(comps).sort()) {
    let f = slugify(name) || "schema";
    for (let i = 2; used.has(f); i++) f = `${slugify(name) || "schema"}-${i}`;
    used.add(f); fileOf.set(name, `schemas/${f}.json`);
  }
  const compRef = /^#\/components\/schemas\/(.+)$/;
  const nameOfRef = (r: string) => { const m = compRef.exec(r); return m ? decodeURIComponent(m[1].replace(/~1/g, "/").replace(/~0/g, "~")) : undefined; };
  // A schema that refers back to itself, directly or through others, cannot be a file with a $ref (that is a cycle). The back edge is cut and said so.
  const edges = new Map<string, Set<string>>();
  const collect = (n: unknown, into: Set<string>) => {
    if (Array.isArray(n)) n.forEach((x) => collect(x, into));
    else if (isObj(n)) { if (typeof n.$ref === "string") { const t = nameOfRef(n.$ref); if (t && fileOf.has(t)) into.add(t); } for (const v of Object.values(n)) collect(v, into); }
  };
  for (const [n, s] of Object.entries(comps)) { const e = new Set<string>(); collect(s, e); edges.set(n, e); }
  const cut = new Set<string>();   // "from->to"
  const color = new Map<string, number>();
  const dfs = (u: string) => {
    color.set(u, 1);
    for (const v of [...(edges.get(u) ?? [])].sort()) {
      if (color.get(v) === 1) { cut.add(`${u}->${v}`); notes.push(`Schema ${u} refers back to ${v}: that reference is replaced by an open object (recursive). Edit schemas/ by hand if you need the exact shape.`); }
      else if (!color.get(v)) dfs(v);
    }
    color.set(u, 2);
  };
  for (const n of Object.keys(comps).sort()) if (!color.get(n)) dfs(n);

  const lookup = (r: string): unknown => {   // non-schema components (parameters, requestBodies, responses) are copied into the operation
    const m = /^#\/components\/(parameters|requestBodies|responses)\/(.+)$/.exec(r);
    return m ? doc.components?.[m[1]]?.[decodeURIComponent(m[2])] : undefined;
  };
  const convert = (n: unknown, from?: string): unknown => {
    if (Array.isArray(n)) return n.map((x) => convert(x, from));
    if (!isObj(n)) return n;
    if (typeof n.$ref === "string") {
      const t = nameOfRef(n.$ref);
      const { $ref: _r, ...sib } = n;
      if (t && fileOf.has(t)) {
        if (from && cut.has(`${from}->${t}`)) return { type: "object", description: `recursive: ${t}`, ...(convert(sib, from) as Obj) };
        return { $ref: fileOf.get(t), ...(convert(sib, from) as Obj) };
      }
      notes.push(`A $ref to ${n.$ref} was not followed (only #/components/schemas/... in this document). It became an open schema.`);
      return convert(sib, from);
    }
    const out: Obj = {};
    for (const [k, v] of Object.entries(n)) out[k] = k === "example" || k === "examples" || k === "default" || k === "enum" || k === "const" ? v : convert(v, from);
    // OpenAPI 3.0 spellings that JSON Schema 2020-12 reads differently.
    if (out.nullable === true && out.type !== undefined) out.type = Array.isArray(out.type) ? [...out.type, "null"] : [out.type, "null"];
    delete out.nullable;
    if (typeof out.exclusiveMinimum === "boolean") { if (out.exclusiveMinimum && out.minimum !== undefined) { out.exclusiveMinimum = out.minimum; delete out.minimum; } else delete out.exclusiveMinimum; }
    if (typeof out.exclusiveMaximum === "boolean") { if (out.exclusiveMaximum && out.maximum !== undefined) { out.exclusiveMaximum = out.maximum; delete out.maximum; } else delete out.exclusiveMaximum; }
    delete out.discriminator; delete out.xml; delete out.externalDocs;
    return out;
  };
  const schemaFiles = [...fileOf].map(([name, file]) => ({ file, body: convert(comps[name], name) }));

  // ---- operations -> endpoints ----
  const existing = loadWorkspace(root);
  const exCol = existing.collections.find((c) => c.meta.name === o.collection);
  const taken = new Set(exCol?.endpoints.map((e) => e.id) ?? []);
  const pathIndex = new Map((exCol?.endpoints ?? []).map((e) => [`${e.method} ${e.path}`, e.id]));
  const used2 = new Set<string>();
  let loginFound = false;
  const resolveObj = (v: unknown): Obj | undefined => { let x = v; for (let i = 0; i < 5 && isObj(x) && typeof x.$ref === "string"; i++) x = lookup(x.$ref); return isObj(x) ? x : undefined; };
  const content = (c: unknown): { type: string; schema?: unknown } | undefined => {
    if (!isObj(c)) return undefined;
    const type = c["application/json"] ? "application/json" : Object.keys(c)[0];
    return type ? { type, schema: isObj(c[type]) ? c[type].schema : undefined } : undefined;
  };
  const endpoints: { id: string; folder: string; data: Obj }[] = [];
  const skipped: ImportReport["skipped"] = [];
  const hash = createHash("sha256").update(text).digest("hex");
  // Decided before the endpoints are built, so provenance.source names the file that really holds this document: a different document under the same name gets a hash suffix.
  const plain = basename(o.sourceName).replace(/[^A-Za-z0-9._-]/g, "_") || "openapi.json";
  const plainFile = join(root, "sources", plain);
  const srcRel = existsSync(plainFile) && readFileSync(plainFile, "utf8") !== text ? `sources/${plain.replace(/(\.[^.]*)?$/, `-${hash.slice(0, 8)}$1`)}` : `sources/${plain}`;
  for (const [rawPath, item] of Object.entries(doc.paths)) {
    if (!isObj(item) || !rawPath.startsWith("/")) continue;
    for (const method of METHODS) {
      const op = item[method];
      if (!isObj(op)) continue;
      const opId = typeof op.operationId === "string" ? op.operationId : "";
      const underBase = !basePath || rawPath.startsWith(basePath);
      const path = basePath && rawPath.startsWith(basePath) ? rawPath.slice(basePath.length) || "/" : rawPath;
      // The first login-looking endpoint becomes the collection's login: role login, no auth, id auth.login, and its own prefix when it sits outside the collection's.
      const loginHere = !loginFound && isLoginOp(method, rawPath);
      if (loginHere) loginFound = true;
      let id = loginHere ? "auth.login" : (opId ? slugify(opId.replace(/([a-z0-9])([A-Z])/g, "$1-$2")) : idFromPath(path, !basePath)) || `${method}-op`;
      if (!loginHere && used2.has(id) && !opId) id = `${id}.${method}`;
      for (let i = 2; used2.has(id); i++) id = id.replace(/-\d+$/, "") + "-" + i;
      used2.add(id);
      const params = [...(Array.isArray(item.parameters) ? item.parameters : []), ...(Array.isArray(op.parameters) ? op.parameters : [])].map(resolveObj).filter((p): p is Obj => !!p);
      const request: Obj = {};
      for (const [where, key] of [["path", "path_params"], ["query", "query"]] as const) {
        const ps = params.filter((p) => p.in === where && typeof p.name === "string");
        if (!ps.length) continue;
        request[key] = Object.fromEntries(ps.map((p) => {
          const s = convert(p.schema ?? {}) as Obj;
          return [p.name, p.description && !s.description ? { ...s, description: String(p.description) } : s];
        }));
      }
      const rb = resolveObj(op.requestBody);
      const rbc = rb && content(rb.content);
      if (rbc) request.body = { content_type: rbc.type, ...(rbc.schema ? { schema: convert(rbc.schema) } : {}) };
      const responses: Obj = {};
      for (const [code, r0] of Object.entries(isObj(op.responses) ? op.responses : {})) {
        if (!/^([1-5][0-9][0-9]|default)$/.test(code)) { notes.push(`${id}: response ${code} skipped (only exact codes and default are kept).`); continue; }
        const r = resolveObj(r0);
        const rc = r && content(r.content);
        responses[code] = { ...(r?.description ? { description: String(r.description) } : {}), ...(rc ? { content_type: rc.type } : {}), ...(rc?.schema ? { schema: convert(rc.schema) } : {}) };
      }
      const tags = Array.isArray(op.tags) ? [...new Set(op.tags.filter((t: unknown) => typeof t === "string"))] : [];
      const summary = typeof op.summary === "string" ? op.summary : "";
      const data: Obj = {
        schema_version: 1, id, method: method.toUpperCase(), path,
        ...(summary ? { summary } : {}), ...(typeof op.description === "string" ? { description: op.description } : {}),
        ...(tags.length ? { tags } : {}),
        status: "draft", requires_human: true, safety: inferSafety(method, rawPath, opId, summary),
        ...(loginHere ? { role: "login", auth: { none: true }, ...(underBase ? {} : { base_path: "" }) } : {}),
        ...(Object.keys(request).length ? { request } : {}), ...(Object.keys(responses).length ? { responses } : {}),
        notes: "Imported from OpenAPI. safety was guessed from the method and the words in the path; check it before approving anything.",
        provenance: { source: srcRel, imported_at: new Date().toISOString(), hash, confidence: "low" },
      };
      const folder = o.byTag && tags.length ? slugify(String(tags[0])).slice(0, 40) : "";
      endpoints.push({ id, folder, data });
    }
  }

  if (loginFound) {
    const has = isObj(colMeta.auth_profiles) && Object.values(colMeta.auth_profiles as Obj).some((p) => isObj(p) && p.login_endpoint === "auth.login");
    if (collectionCreated && !colMeta.auth_profiles) {
      colMeta.auth_profiles = { user: { type: "bearer", login_endpoint: "auth.login" } }; colMeta.default_auth_profile = "user";
      notes.push("A login endpoint was found: it is auth.login (role: login), and the new collection got an auth profile \"user\" that uses it. Log in from the UI; check the token path in the profile if the token is not found.");
    } else if (!has) notes.push("A login endpoint was found and imported as auth.login (role: login). Add an auth profile with login_endpoint: auth.login to this collection (apistack collection create --login-from-import does it for a new one).");
  }

  // ---- decide what may be written ----
  const exFiles = new Map<string, { file: string; marks: string[]; status?: string }>();
  if (exCol) {
    for (const { file } of walkEndpoints(join(colDir, "endpoints")).files) {
      try { const e = parse(readFileSync(file, "utf8")) as Obj; if (typeof e?.id === "string") exFiles.set(e.id, { file, marks: Array.isArray(e.marks) ? e.marks : [], status: e.status }); } catch { /* reported by info */ }
    }
  }
  const created: string[] = [], overwritten: string[] = [], writes: { file: string; text: string }[] = [];
  for (const e of endpoints) {
    const ex = exFiles.get(e.id);
    const same = pathIndex.get(`${e.data.method} ${e.data.path}`);
    if (ex) {
      const marks = ex.marks.filter((m) => PROTECTED_MARKS.includes(m));
      if (marks.length) { skipped.push({ id: e.id, why: `exists and is marked ${marks.join(", ")}` }); continue; }
      if (ex.status === "verified") { skipped.push({ id: e.id, why: "exists with status: verified" }); continue; }
      if (!o.overwrite) { skipped.push({ id: e.id, why: "already exists (use --overwrite to replace unmarked ones)" }); continue; }
    } else if (same) { skipped.push({ id: e.id, why: `${e.data.method} ${e.data.path} already exists as ${same}` }); continue; }
    const problems = validate("endpoint", e.data);
    if (problems.length) { skipped.push({ id: e.id, why: `would not validate: ${problems[0]}` }); continue; }
    const file = ex?.file ?? join(colDir, "endpoints", ...(e.folder ? [e.folder] : []), `${e.id}.yaml`);
    writes.push({ file, text: stringify(e.data, { aliasDuplicateObjects: false }) });
    (ex ? overwritten : created).push(e.id);
  }

  const report: ImportReport = { collection: o.collection, collectionCreated, created, overwritten, skipped, schemas: schemaFiles.map((s) => s.file), notes: [...new Set(notes)], source: srcRel, problems: [] };
  if (o.dryRun) return report;
  mkdirSync(colDir, { recursive: true });
  if (collectionCreated) writeAtomic(colFile, stringify(colMeta), "utf8");
  // Shared schemas are written even when an endpoint was skipped: the next import or a hand-written endpoint can use them. Existing ones are kept.
  for (const s of schemaFiles) {
    const f = join(colDir, ...s.file.split("/"));
    if (existsSync(f)) {
      // Never overwritten: a person may have edited it. Say when it no longer matches the document, because endpoints point at it.
      let same = false;
      try { same = canonJson(JSON.parse(readFileSync(f, "utf8"))) === canonJson(s.body); } catch { /* unreadable: counts as different */ }
      report.notes.push(same ? `${s.file} already exists and matches the document; kept.` : `${s.file} already exists and DIFFERS from the document; kept as it is (not overwritten). Endpoints imported now point at your version.`);
      continue;
    }
    mkdirSync(dirname(f), { recursive: true }); writeAtomic(f, JSON.stringify(s.body, null, 2) + "\n", "utf8");
  }
  for (const w of writes) { mkdirSync(dirname(w.file), { recursive: true }); writeAtomic(w.file, w.text, "utf8"); }
  mkdirSync(join(root, "sources"), { recursive: true });
  const srcFile = join(root, ...srcRel.split("/"));
  writeAtomic(srcFile, text, "utf8");
  const after = loadWorkspace(root);
  report.problems = after.problems.filter((p) => !existing.problems.includes(p));
  return report;
}

export function formatImport(r: ImportReport, dry: boolean): string {
  const v = dry ? ["would create", "would replace"] : ["created", "replaced"];
  const lines = [`${dry ? "Dry run. " : ""}${r.collection}${r.collectionCreated ? " (new collection)" : ""}: ${v[0]} ${r.created.length} endpoint(s), ${v[1]} ${r.overwritten.length}, skipped ${r.skipped.length}, ${r.schemas.length} shared schema file(s).`];
  for (const s of r.skipped.slice(0, 30)) lines.push(`  skipped ${s.id}: ${s.why}`);
  if (r.skipped.length > 30) lines.push(`  ... and ${r.skipped.length - 30} more skipped`);
  for (const n of r.notes.slice(0, 20)) lines.push(`  note: ${n}`);
  for (const p of r.problems) lines.push(`  PROBLEM: ${p}`);
  if (!dry) lines.push(`Original saved as ${r.source}. All endpoints are drafts with requires_human: true; safety is a guess (confidence: low), so review it.`);
  return lines.join("\n");
}
