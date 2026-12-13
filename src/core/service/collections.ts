import { isFormEndpoint } from "./shared.js";
import { DEFAULT_KEEP_DAYS } from "../history.js";
import { chipCount, cleanUp } from "../payloads.js";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument, stringify } from "yaml";
import { secretAccount } from "../secrets.js";
import { slugify } from "../workspace.js";
import { validate } from "../schemas.js";
import { writeAtomic } from "../atomic.js";
import type { Core } from "./core.js";
import type { Auth } from "./auth.js";
import { hashOf } from "./shared.js";

/** Collections and environments. */
export class Collections {
  constructor(private core: Core, private auth: Auth) {}

  /**
   * `title` is the free-text label; `name` (the folder, lowercase, no spaces) is derived from it unless given. The folder name is the key for
   * logins, flows, runs and approvals, which is why it is fixed and the title is what can change.
   */
  humanCreateCollection(input: { title?: string; name?: string; description?: string; environment?: string; base_path?: string; share_login?: boolean }): { name: string } {
    const title = input.title?.trim() || undefined;
    const name = input.name?.trim() || slugify(title ?? "");
    if (!name) throw new Error("Could not make a folder name from that. Type an id with lowercase letters, digits, - or _.");
    const dir = this.core.collectionDir(name);
    if (existsSync(dir)) throw new Error(`A collection with the id ${name} already exists. Change the id.`);
    const w = this.core.ws();
    if (title && w.collections.some((c) => (c.meta.title ?? c.meta.name).toLowerCase() === title.toLowerCase())) throw new Error(`There is already a collection called ${title}.`);
    const col: Record<string, unknown> = {
      schema_version: 1, name, ...(title && title !== name ? { title } : {}), ...(input.description ? { description: input.description } : {}),
      order: Math.max(0, ...w.collections.map((c) => c.meta.order ?? 0)) + 10,
      ...(input.environment ? { environment: input.environment } : {}), ...(input.base_path ? { base_path: input.base_path } : {}), ...(input.share_login ? { share_login: true } : {}),
    };
    const problems = validate("collection", col);
    if (problems.length) throw new Error(problems.join("; "));
    if (input.environment && !w.meta.environments.some((e) => e.id === input.environment)) throw new Error("Unknown environment");
    mkdirSync(join(dir, "endpoints"), { recursive: true });
    writeAtomic(join(dir, "collection.yaml"), stringify(col), "utf8");
    this.core.audit.write({ type: "collection_created", actor: "human", collection: name });
    this.core.notice("collection.added", { collection: name }, `Human added collection ${title ?? name} (id ${name}).`);
    return { name };
  }


  /** Only the fields the Docs page edits. Auth profiles stay in the file, except the starter login that New endpoint can add (checkbox, only when the collection has none). */
  humanUpdateCollection(name: string, patch: { title?: string; description?: string; environment?: string; base_path?: string; share_login?: boolean }): void {
    const file = join(this.core.collectionDir(name), "collection.yaml");
    if (!existsSync(file)) throw new Error(`Unknown collection ${name}`);
    const doc = parseDocument(readFileSync(file, "utf8"));
    if (patch.environment && !this.core.ws().meta.environments.some((e) => e.id === patch.environment)) throw new Error("Unknown environment");
    // The label only: the folder and name never change, so logins, flows and history keep pointing at the same collection.
    if (patch.title !== undefined) {
      if (typeof patch.title !== "string") throw new Error("The name must be text.");
      const t = patch.title.trim();
      if (t && this.core.ws().collections.some((c) => c.meta.name !== name && (c.meta.title ?? c.meta.name).toLowerCase() === t.toLowerCase())) throw new Error(`There is already a collection called ${t}.`);
      patch = { ...patch, title: t === name ? "" : t };
    }
    for (const k of ["title", "description", "environment", "base_path"] as const) {
      if (patch[k] === undefined) continue;
      if (patch[k] === "") doc.deleteIn([k]); else doc.setIn([k], patch[k]);
    }
    // Off is written as no key at all, so a file that never used it stays readable by an older version.
    if (patch.share_login !== undefined) { if (patch.share_login) doc.setIn(["share_login"], true); else doc.deleteIn(["share_login"]); }
    const problems = validate("collection", doc.toJS());
    if (problems.length) throw new Error(problems.join("; "));
    writeAtomic(file, doc.toString(), "utf8");
    this.core.audit.write({ type: "collection_updated", actor: "human", collection: name, share_login: patch.share_login });
  }


  /** Writes history.keep_days in apistack.yaml, leaving the rest of the file as it is. */
  humanSaveHistoryKeep(days: number): { keep_days: number } {
    if (!Number.isInteger(days) || days < 0) throw new Error("keep_days must be a whole number of days, 0 to keep everything");
    const file = join(this.core.o.workspaceRoot, "apistack.yaml");
    const doc = parseDocument(readFileSync(file, "utf8"));
    doc.setIn(["history", "keep_days"], days);
    writeAtomic(file, doc.toString(), "utf8");
    cleanUp(this.core.o.workspaceRoot, days);
    this.core.audit.write({ type: "history_keep_changed", actor: "human", keep_days: days });
    return { keep_days: days };
  }

  /**
   * Replaces the environment list. Ids are stable keys for credentials, so renaming never orphans a token.
   * Removing an environment also removes the credentials stored for it; hiding one removes nothing.
   */
  async humanSaveEnvironments(list: { id?: string; name: string; color?: string; url?: string; hidden?: boolean; production?: boolean }[], baseHash: string): Promise<{ removed: string[]; hash: string }> {
    const w = this.core.ws();
    const file = join(this.core.o.workspaceRoot, "apistack.yaml");
    const used = new Set(list.map((e) => e.id).filter(Boolean) as string[]);
    const next = list.map((e) => {
      let id = e.id;
      if (!id) {
        const base = slugify(e.name) || "env";
        id = base;
        for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
        used.add(id);
      }
      const old = w.meta.environments.find((x) => x.id === id);
      return {
        id, name: e.name.trim(), ...(e.color ? { color: e.color } : {}), ...(e.url?.trim() ? { url: e.url.trim().replace(/\/+$/, "") } : {}),
        ...(e.hidden ? { hidden: true } : {}), ...(e.production ? { production: true } : {}),
        ...(old?.variables ? { variables: old.variables } : {}),
      };
    });
    if (new Set(next.map((e) => e.id)).size !== next.length) throw new Error("Two environments share an id");
    if (new Set(next.map((e) => e.name.toLowerCase())).size !== next.length) throw new Error("Two environments have the same name");
    if (!next.some((e) => !e.hidden)) throw new Error("Keep at least one environment visible");
    // The list replaces the one in the file, so it must have been made from the file as it is now.
    const current = readFileSync(file, "utf8");
    if (hashOf(current) !== baseHash) throw new Error("The environments file changed on disk since this list was loaded (the agent may have edited it). Nothing was saved.");
    const doc = parseDocument(current);
    doc.set("environments", doc.createNode(next, { aliasDuplicateObjects: false }));
    const problems = validate("workspace", doc.toJS());
    if (problems.length) throw new Error(problems.join("; "));
    const removed = w.meta.environments.map((e) => e.id).filter((id) => !next.some((e) => e.id === id));
    for (const id of removed) {
      for (const c of w.collections) for (const pn of Object.keys(c.meta.auth_profiles ?? {})) await this.core.o.secrets.delete(secretAccount(w.meta.name, c.meta.name, pn, id));
    }
    const text = doc.toString();
    writeAtomic(file, text, "utf8");
    this.core.audit.write({ type: "environments_saved", actor: "human", removed: removed.join(",") || undefined });
    this.core.notice("environments.changed", {}, `Human changed the environments (${next.map((e) => e.name).join(", ")}).${removed.length ? " Removed: " + removed.join(", ") + "." : ""}`);
    return { removed, hash: hashOf(text) };
  }


  humanReorderCollections(names: string[]): void {
    names.forEach((n, i) => {
      const file = join(this.core.collectionDir(n), "collection.yaml");
      if (!existsSync(file)) throw new Error(`Unknown collection ${n}`);
      const doc = parseDocument(readFileSync(file, "utf8"));
      doc.setIn(["order", ], (i + 1) * 10);
      writeAtomic(file, doc.toString(), "utf8");
    });
    this.core.audit.write({ type: "collections_reordered", actor: "human" });
  }


  /** Everything the sidebar needs in one call. Credential values never appear, only per-environment status. */
  async humanCollections() {
    // Read before the list is loaded: a change in between then refuses the next save instead of slipping through it.
    const environmentsHash = hashOf(readFileSync(join(this.core.o.workspaceRoot, "apistack.yaml"), "utf8"));
    const w = this.core.ws();
    const auth = await this.auth.authStatus();
    return {
      environments_hash: environmentsHash,
      environments: w.meta.environments,
      collections: w.collections.map((c) => ({
        name: c.meta.name, title: c.meta.title, description: c.meta.description, order: c.meta.order,
        environment: c.meta.environment, base_path: c.meta.base_path ?? "", share_login: c.meta.share_login === true,
        profiles: Object.entries(c.meta.auth_profiles ?? {}).map(([name, p]) => ({
          name, type: p.type, from: p.auth_from, login_endpoint: p.login_endpoint, apply: p.apply ? { in: p.apply.in, name: p.apply.name, prefix: p.apply.prefix } : undefined,
          status: Object.fromEntries(auth.filter((a) => a.collection === c.meta.name && a.profile === name).map((a) => [a.env, a.status])),
          shared_with: Object.fromEntries(auth.filter((a) => a.collection === c.meta.name && a.profile === name && a.shared_with).map((a) => [a.env, a.shared_with])),
        })),
        folders: c.folderList,
        endpoints: c.endpoints.map((e) => ({ id: e.id, payloads: e.role === "login" ? 0 : chipCount(this.core.o.workspaceRoot, c.meta.name, e.id, { examples: e.examples?.length ?? 0, form: isFormEndpoint(e), keepDays: w.meta.history?.keep_days ?? DEFAULT_KEEP_DAYS }), folder: c.folders[e.id] ?? "", method: e.method, path: e.path, summary: e.summary, tags: e.tags ?? [], role: e.role, safety: e.safety, requires_human: e.requires_human, status: e.status ?? "draft" })),
      })),
    };
  }
}
