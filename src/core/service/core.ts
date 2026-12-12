import { exampleSecrets } from "../example-secrets.js";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { parse, stringify } from "yaml";
import { AuditLog } from "../audit.js";
import { type RunInput } from "../runner.js";
import { secretAccount, type StoredCredential } from "../secrets.js";
import { loadWorkspace, walkEndpoints } from "../workspace.js";
import type { Endpoint, LoadedWorkspace } from "../types.js";
import { writeAtomic } from "../atomic.js";
import { ServiceOptions, COLLECTION_NAME, ENDPOINT_ID } from "./shared.js";

/** What every area needs: the workspace, its paths, who holds a credential, and the notices left for the agent. */
export class Core {
  readonly audit: AuditLog;
  readonly fetchImpl: typeof fetch;
  constructor(readonly o: ServiceOptions) {
    this.audit = new AuditLog(o.workspaceRoot);
    this.fetchImpl = o.fetchImpl ?? fetch;
  }

  ws(): LoadedWorkspace { return loadWorkspace(this.o.workspaceRoot); }

  dir(name: string) { const d = join(this.o.workspaceRoot, name); mkdirSync(d, { recursive: true }); return d; }


  // ---------- auth status (agent sees status only) ----------
  /** The collection and profile that actually hold the credential: a profile may borrow another collection's login. */
  owner(w: LoadedWorkspace, collection: string, profile: string): { collection: string; profile: string; borrowed: boolean } {
    const from = w.collections.find((c) => c.meta.name === collection)?.meta.auth_profiles?.[profile]?.auth_from;
    if (!from) return { collection, profile, borrowed: false };
    const [c, p] = from.split("/");
    return { collection: c, profile: p, borrowed: true };
  }


  // ---------- shared logins ----------
  /**
   * "METHOD url" of a profile's login request in one environment: where its password goes and where its token comes from.
   * Undefined when the profile has no login request of its own, or the environment has no URL.
   */
  loginAddress(w: LoadedWorkspace, collection: string, profile: string, env: string): string | undefined {
    const c = w.collections.find((x) => x.meta.name === collection);
    const p = c?.meta.auth_profiles?.[profile];
    // A basic profile sends a user:password pair, not a token: it is never mixed with tokens.
    if (!c || !p?.login_endpoint || p.auth_from || p.type === "basic" || p.type === "none") return undefined;
    const ep = c.endpoints.find((e) => e.id === p.login_endpoint && e.role === "login");
    const url = w.meta.environments.find((e) => e.id === env)?.url;
    if (!ep || !url) return undefined;
    const base = url.replace(/\/+$/, "") + (ep.base_path ?? c.meta.base_path ?? "");
    try { return `${ep.method} ${new URL(base.replace(/\/+$/, "") + ep.path).href}`; } catch { return undefined; }
  }


  /**
   * The other collections that share this profile's login in an environment. Both sides must set share_login, and only a collection's
   * default profile takes part, so two accounts of one collection (say admin and user) are never mixed.
   */
  sharedWith(w: LoadedWorkspace, collection: string, profile: string, env: string): { collection: string; profile: string }[] {
    const shared = (c: LoadedWorkspace["collections"][number]) => {
      const names = Object.keys(c.meta.auth_profiles ?? {});
      return c.meta.share_login === true ? c.meta.default_auth_profile ?? (names.length === 1 ? names[0] : undefined) : undefined;
    };
    const self = w.collections.find((c) => c.meta.name === collection);
    if (!self || shared(self) !== profile) return [];
    const mine = this.loginAddress(w, collection, profile, env);
    if (!mine) return [];
    return w.collections.flatMap((c) => {
      const p = c === self ? undefined : shared(c);
      return p && this.loginAddress(w, c.meta.name, p, env) === mine ? [{ collection: c.meta.name, profile: p }] : [];
    });
  }


  async storedCredential(w: LoadedWorkspace, collection: string, profile: string, env: string, cache?: Map<string, Promise<string | undefined>>): Promise<StoredCredential | undefined> {
    const account = secretAccount(w.meta.name, collection, profile, env);
    let read = cache?.get(account);
    if (!read) { read = this.o.secrets.get(account); cache?.set(account, read); }
    const raw = await read;
    if (!raw) return undefined;
    try { return JSON.parse(raw) as StoredCredential; } catch { return undefined; }
  }


  /** Its own stored credential, plus those of the collections sharing the login, as long as they were obtained at this very address. */
  async credentials(w: LoadedWorkspace, collection: string, profile: string, env: string, cache?: Map<string, Promise<string | undefined>>): Promise<StoredCredential[]> {
    const o = this.owner(w, collection, profile);
    const own = await this.storedCredential(w, o.collection, o.profile, env, cache);
    const out = own ? [own] : [];
    const others = this.sharedWith(w, o.collection, o.profile, env);
    if (others.length) {
      const mine = this.loginAddress(w, o.collection, o.profile, env);
      for (const m of others) {
        const c = await this.storedCredential(w, m.collection, m.profile, env, cache);
        if (c && c.login_address === mine) out.push(c);
      }
    }
    return out;
  }


  /** The one that is used: a live one before an expired one, then the newest. */
  async credential(w: LoadedWorkspace, collection: string, profile: string, env: string, cache?: Map<string, Promise<string | undefined>>): Promise<StoredCredential | undefined> {
    const all = await this.credentials(w, collection, profile, env, cache);
    const dead = (c: StoredCredential) => (c.expires_at && Date.parse(c.expires_at) <= Date.now() ? 1 : 0);
    return all.sort((a, b) => dead(a) - dead(b) || b.obtained_at.localeCompare(a.obtained_at))[0];
  }


  /** Every credential this collection can use in any environment, so redaction covers them all, the ones not picked included. */
  async knownSecrets(w: LoadedWorkspace, collection: string): Promise<string[]> {
    const c = w.collections.find((x) => x.meta.name === collection);
    const out = new Set<string>();
    for (const name of Object.keys(c?.meta.auth_profiles ?? {})) {
      for (const e of w.meta.environments) {
        for (const cred of await this.credentials(w, collection, name, e.id)) { out.add(cred.value); if (cred.refresh_token) out.add(cred.refresh_token); }
      }
    }
    return [...out];
  }


  context(run: Pick<RunInput, "collection" | "endpoint" | "env">) {
    const w = this.ws();
    const collection = w.collections.find((c) => c.meta.name === run.collection);
    if (!collection) return { error: `Unknown collection ${run.collection}` };
    const ep = collection.endpoints.find((e) => e.id === run.endpoint);
    if (!ep) return { error: `Unknown endpoint ${run.collection}/${run.endpoint}` };
    const env = w.meta.environments.find((e) => e.id === run.env);
    if (!env) return { error: `Unknown environment ${run.env}` };
    return { w, collection, ep, env };
  }


  async missingLogin(w: LoadedWorkspace, collection: string, profile: string | undefined, env: string): Promise<{ status: "needs_login"; profile: string; message: string } | undefined> {
    if (!profile) return undefined;
    const p = w.collections.find((c) => c.meta.name === collection)?.meta.auth_profiles?.[profile];
    if (!p || p.type === "none") return undefined;
    const cred = await this.credential(w, collection, profile, env);
    if (!cred && this.o.secrets.isLocked?.()) return { status: "needs_login", profile, message: "The token vault is locked. Ask the human to unlock it in Settings, Tokens." };
    if (!cred) return { status: "needs_login", profile, message: `Profile ${profile} has no credential in ${env}. Ask the human to log in to this collection.` };
    if (cred.expires_at && Date.parse(cred.expires_at) <= Date.now()) return { status: "needs_login", profile, message: `Credential for profile ${profile} has expired. Ask the human to log in again.` };
    return undefined;
  }


  // ---------- docs: collections, endpoints (human) ----------
  collectionDir(name: string): string {
    if (!COLLECTION_NAME.test(name)) throw new Error("Invalid collection name");
    return join(this.o.workspaceRoot, "collections", name);
  }


  endpointFile(collection: string, id: string): string {
    if (!ENDPOINT_ID.test(id)) throw new Error("Invalid endpoint id");
    const dir = join(this.collectionDir(collection), "endpoints");
    if (!existsSync(dir)) throw new Error(`Unknown endpoint ${collection}/${id}`);
    const { files } = walkEndpoints(dir);
    // A file named like the id is only taken when it also says so inside: with folders two files can share a name, and an agent can name files freely.
    const idOf = (file: string) => { try { return (parse(readFileSync(file, "utf8")) as { id?: string })?.id; } catch { return undefined; } };
    const named = files.find((f) => basename(f.file).replace(/\.ya?ml$/, "") === id && idOf(f.file) === id);
    if (named) return named.file;
    for (const { file } of files) {
      try { if ((parse(readFileSync(file, "utf8")) as { id?: string })?.id === id) return file; } catch { /* skip */ }
    }
    throw new Error(`Unknown endpoint ${collection}/${id}`);
  }


  /**
   * A folder path under endpoints/ as typed by the human or an agent: "a" or "a/b", each part lowercase letters, digits, - or _.
   * Anything that could leave endpoints/ (.., absolute, backslash, dot-folders) is refused here, before any path is built.
   */
  cleanFolder(folder: string | undefined): string {
    const f = (folder ?? "").trim();
    if (!f) return "";
    const parts = f.split("/");   // a leading or doubled slash gives an empty part, which is refused below
    if (parts.length > 4) throw new Error("Folders can be nested at most 4 levels deep.");
    for (const p of parts) if (!COLLECTION_NAME.test(p)) throw new Error(`Invalid folder name "${p}". Use lowercase letters, digits, - and _, separated by /.`);
    return parts.join("/");
  }

  folderDir(collection: string, folder: string): string {
    const root = join(this.collectionDir(collection), "endpoints");
    const dir = join(root, ...(folder ? folder.split("/") : []));
    if (dir !== root && !dir.startsWith(root + sep)) throw new Error("Invalid folder");
    return dir;
  }


  /** A login endpoint exists to carry a password, so its examples may never hold one. Other endpoints only get a warning when loaded. */
  noLoginSecrets(ep: unknown) {
    const e = ep as Endpoint;
    if (e?.role !== "login") return;
    const hits = exampleSecrets(e);
    if (hits.length) throw new Error(`A login endpoint's examples cannot hold a password (${hits.slice(0, 3).join(", ")}). Delete the value or write a placeholder such as "<password>"; you type the real one when you log in.`);
  }


  notice(type: string, target: { collection?: string; endpoint?: string }, message: string, payload?: object, actor: "human" | "system" = "human") {
    const now = new Date();
    const id = `${now.toISOString().slice(0, 10).replaceAll("-", "")}-${now.toISOString().slice(11, 19).replaceAll(":", "")}-${randomUUID().slice(0, 4)}`;
    const item = { schema_version: 1, id, created_at: now.toISOString(), actor, kind: "notice", type, target, message, ...(payload ? { payload } : {}), status: "new" };
    writeAtomic(join(this.dir("inbox"), `${id}.yaml`), stringify(item), "utf8");
  }
}
