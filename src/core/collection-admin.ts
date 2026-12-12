import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { parse, parseDocument, stringify } from "yaml";
import { AuditLog } from "./audit.js";
import { readDiscovery } from "./discovery.js";
import { secretAccount, type SecretStore } from "./secrets.js";
import { validate } from "./schemas.js";
import { renameCollectionInWatches } from "./watch.js";
import { loadWorkspace } from "./workspace.js";
import { writeAtomic } from "./atomic.js";
import { renameCollectionPayloads } from "./payloads.js";

const NAME = /^[a-z0-9][a-z0-9_-]*$/;

export interface CreateOptions { title?: string; basePath?: string; environment?: string; loginFromImport?: boolean }

/**
 * `apistack collection create`: a collection.yaml without writing it by hand. With --login-from-import it also declares an auth profile that points at
 * the login endpoint `apistack import openapi` makes (id auth.login), so the import and the profile meet without editing.
 */
export function createCollection(root: string, name: string, o: CreateOptions = {}): { file: string; notes: string[] } {
  if (!NAME.test(name)) throw new Error("The collection name is the folder: lowercase letters, digits, - and _ only.");
  const ws = loadWorkspace(root);
  const dir = join(root, "collections", name);
  if (existsSync(join(dir, "collection.yaml"))) throw new Error(`Collection ${name} already exists.`);
  if (o.environment && !ws.meta.environments.some((e) => e.id === o.environment)) throw new Error(`No environment "${o.environment}" (have: ${ws.meta.environments.map((e) => e.id).join(", ")}).`);
  if (o.basePath !== undefined && !/^(\/[^\s?#]*)?$/.test(o.basePath)) throw new Error("--base-path must look like /api/v4 (no spaces, ? or #).");
  const c: Record<string, unknown> = { schema_version: 1, name };
  if (o.title) c.title = o.title;
  if (o.environment) c.environment = o.environment;
  if (o.basePath) c.base_path = o.basePath.replace(/\/+$/, "");
  const notes: string[] = [];
  if (o.loginFromImport) {
    c.default_auth_profile = "user";
    c.auth_profiles = { user: { type: "bearer", login_endpoint: "auth.login" } };
    notes.push("The profile \"user\" points at the endpoint auth.login. Until `apistack import openapi` (or you) creates it, apistack info reports that as a problem.");
  }
  const problems = validate("collection", c);
  if (problems.length) throw new Error(problems.join("; "));
  mkdirSync(join(dir, "endpoints"), { recursive: true });
  writeAtomic(join(dir, "collection.yaml"), stringify(c), "utf8");
  return { file: join(dir, "collection.yaml"), notes };
}

export interface RenameReport {
  from: string; to: string;
  credentials: number; runs: number; approvals: number; flows: number; inbox: number; profiles: number; watches: number; payloads: number;
  warnings: string[];
}

const jsonFiles = (d: string) => (existsSync(d) ? readdirSync(d).filter((n) => n.endsWith(".json")).map((n) => join(d, n)) : []);
const yamlFiles = (d: string) => (existsSync(d) ? readdirSync(d).filter((n) => /\.ya?ml$/.test(n)).map((n) => join(d, n)) : []);

/**
 * `apistack collection rename <old> <new>`. The name is the folder and the key of everything kept about the collection, so all of it moves together:
 * the folder (observed data goes with it), `name` in collection.yaml, saved logins (copied under the new key first, the old ones removed last), run
 * records, approvals, flow steps, other collections' `auth_from`, inbox targets and watches. The audit log is only added to, never rewritten.
 * What cannot be reached is said in `warnings`: this browser's pins, folds and held run results belong to the browser.
 */
export async function renameCollection(root: string, from: string, to: string, secrets: SecretStore): Promise<RenameReport> {
  if (!NAME.test(to)) throw new Error("The new name is the folder: lowercase letters, digits, - and _ only.");
  if (from === to) throw new Error("The new name is the same as the old one.");
  const ws = loadWorkspace(root);
  const col = ws.collections.find((c) => c.meta.name === from);
  if (!col) throw new Error(`No collection "${from}" (have: ${ws.collections.map((c) => c.meta.name).join(", ") || "none"}).`);
  if (existsSync(join(root, "collections", to))) throw new Error(`There is already a folder collections/${to}.`);
  const live = readDiscovery(root);
  if (live && !live.stale) throw new Error(`A server for this workspace is running (process ${live.pid}). Stop it first (Ctrl+C), so nothing is written under the old name while it moves.`);
  if (secrets.isLocked?.()) throw new Error("The token vault is locked. Unlock it (Settings, Tokens) first, so the saved logins can move with the collection.");

  const warnings: string[] = [];
  const rep: RenameReport = { from, to, credentials: 0, runs: 0, approvals: 0, flows: 0, inbox: 0, profiles: 0, watches: 0, payloads: 0, warnings };
  const envIds = ws.meta.environments.map((e) => e.id);
  const profiles = Object.keys(col.meta.auth_profiles ?? {});

  // 1. Logins: copy first. A failure here changes nothing else.
  const moved: string[] = [];
  try {
    for (const p of profiles) for (const e of envIds) {
      const v = await secrets.get(secretAccount(ws.meta.name, from, p, e));
      if (v === undefined) continue;
      await secrets.set(secretAccount(ws.meta.name, to, p, e), v);
      moved.push(secretAccount(ws.meta.name, from, p, e)); rep.credentials++;
    }
  } catch (e) {
    for (const p of profiles) for (const env of envIds) await secrets.delete(secretAccount(ws.meta.name, to, p, env)).catch(() => undefined);
    throw new Error(`Could not copy the saved logins (${(e as Error).message}); nothing was changed.`);
  }

  // 2. The folder and its name.
  const oldDir = join(root, "collections", from), newDir = join(root, "collections", to);
  try {
    renameSync(oldDir, newDir);
    const d = parseDocument(readFileSync(join(newDir, "collection.yaml"), "utf8"));
    d.set("name", to);
    writeAtomic(join(newDir, "collection.yaml"), d.toString(), "utf8");
  } catch (e) {
    try { if (existsSync(newDir) && !existsSync(oldDir)) renameSync(newDir, oldDir); } catch { /* reported below */ }
    for (const p of profiles) for (const env of envIds) await secrets.delete(secretAccount(ws.meta.name, to, p, env)).catch(() => undefined);
    throw new Error(`Could not rename the folder (${(e as Error).message}); the saved logins copied for it were removed.`);
  }

  // 3. Everything that names it. A file that cannot be read or written is a warning, not a stop: the folder has moved already.
  const touch = (label: string, fn: () => boolean) => { try { return fn(); } catch (e) { warnings.push(`${label}: ${(e as Error).message}`); return false; } };
  for (const f of jsonFiles(join(root, "runs"))) if (touch(f, () => { const r = JSON.parse(readFileSync(f, "utf8")); if (r.collection !== from) return false; r.collection = to; writeAtomic(f, JSON.stringify(r, null, 2), "utf8"); return true; })) rep.runs++;
  for (const f of jsonFiles(join(root, "approvals"))) if (touch(f, () => {
    const a = JSON.parse(readFileSync(f, "utf8")); if (a.collection !== from) return false;
    a.collection = to;
    // The approval hash covers the collection name, so a waiting approval no longer matches what would be sent. It has to be asked for again.
    if (a.status === "pending") { a.status = "stale"; a.error = "The collection was renamed. Ask for the run again."; }
    writeAtomic(f, JSON.stringify(a, null, 2), "utf8"); return true;
  })) rep.approvals++;
  for (const f of yamlFiles(join(root, "flows"))) if (touch(f, () => {
    const d = parseDocument(readFileSync(f, "utf8")); let hit = false;
    const steps = d.get("steps", true) as { items?: { get(k: string): unknown; set(k: string, v: unknown): void }[] } | undefined;
    for (const st of steps?.items ?? []) { const e = st.get("endpoint"); if (typeof e === "string" && e.startsWith(from + "/")) { st.set("endpoint", to + e.slice(from.length)); hit = true; } }
    if (hit) writeAtomic(f, d.toString(), "utf8");
    return hit;
  })) rep.flows++;
  for (const f of yamlFiles(join(root, "inbox"))) if (touch(f, () => {
    const it = parse(readFileSync(f, "utf8")) as { target?: { collection?: string } }; if (it?.target?.collection !== from) return false;
    it.target.collection = to; writeAtomic(f, stringify(it), "utf8"); return true;
  })) rep.inbox++;
  for (const other of ws.collections) {
    if (other.meta.name === from) continue;
    const f = join(root, "collections", other.meta.name, "collection.yaml");
    touch(f, () => {
      const d = parseDocument(readFileSync(f, "utf8")); let hit = false;
      const ap = d.get("auth_profiles", true) as { items?: { value: { get(k: string): unknown; set(k: string, v: unknown): void } }[] } | undefined;
      for (const pair of ap?.items ?? []) { const af = pair.value?.get?.("auth_from"); if (typeof af === "string" && af.startsWith(from + "/")) { pair.value.set("auth_from", to + af.slice(from.length)); hit = true; rep.profiles++; } }
      if (hit) writeAtomic(f, d.toString(), "utf8");
      return hit;
    });
  }
  touch("payloads", () => { rep.payloads = renameCollectionPayloads(root, from, to); return true; });
  touch("watches", () => { rep.watches = renameCollectionInWatches(root, from, to); return true; });

  // 4. The old logins go last, once the new key is in use.
  for (const acct of moved) await secrets.delete(acct).catch((e: Error) => warnings.push(`could not remove an old saved login: ${e.message}`));

  new AuditLog(root).write({ type: "collection_renamed", actor: "human", from, to, credentials: rep.credentials, runs: rep.runs, approvals: rep.approvals, flows: rep.flows });
  const after = loadWorkspace(root);
  for (const p of after.problems.filter((x) => !ws.problems.includes(x))) warnings.push(`new problem after the rename: ${p}`);
  warnings.push("This browser keeps pins, open folders and held run results under the old name; they start empty under the new one. Nothing else is lost.");
  if (rep.approvals) warnings.push("Waiting approvals of this collection were marked stale: ask for those runs again.");
  return rep;
}

export function formatRename(r: RenameReport): string {
  const lines = [`Renamed ${r.from} to ${r.to}.`, `  moved: ${r.credentials} saved login(s), ${r.runs} run record(s), ${r.approvals} approval(s), ${r.flows} flow(s), ${r.inbox} inbox item(s), ${r.payloads} saved payload(s), ${r.profiles} borrowed login profile(s), ${r.watches} watch(es). The folder (with its observed data) was renamed and recorded in audit.log.`];
  for (const w of r.warnings) lines.push(`  note: ${w}`);
  return lines.join("\n");
}
