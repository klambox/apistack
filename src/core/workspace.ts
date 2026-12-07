import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { beginLoad, cachedRead, endLoad, seenFiles, stats, sweep } from "./filecache.js";
import { exampleSecrets, exampleSecretWarning } from "./example-secrets.js";
import { hasRef, resolveEndpoint, schemasEpoch } from "./refs.js";
import type { SchemaName } from "./schemas.js";
import type { Endpoint, Flow, InboxItem, LoadedCollection, LoadedWorkspace, Collection, WorkspaceMeta } from "./types.js";

/** "Staging EU" -> "staging-eu". Used for ids only; the name stays free text. */
export function slugify(name: string): string {
  return name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function listYaml(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".yaml") || n.endsWith(".yml"))
    .sort()
    .map((n) => join(dir, n));
}

const MAX_FOLDER_DEPTH = 4;

/**
 * Every endpoint file under an endpoints/ folder, with the folder it sits in ("" at the top, "a/b" nested; always "/" so it is the same on Windows),
 * plus every folder, empty ones included. Dot-folders and symlinks are skipped so a link cannot pull in files from elsewhere, and depth is capped.
 */
export function walkEndpoints(root: string): { files: { file: string; folder: string }[]; folders: string[]; tooDeep: string[] } {
  const files: { file: string; folder: string }[] = [], folders: string[] = [], tooDeep: string[] = [];
  const rel = (d: string) => relative(root, d).split(sep).join("/");
  const walk = (dir: string, depth: number) => {
    for (const f of listYaml(dir)) files.push({ file: f, folder: rel(dir) });
    for (const n of readdirSync(dir).sort()) {
      if (n.startsWith(".")) continue;
      const sub = join(dir, n);
      let st; try { st = lstatSync(sub); } catch { continue; }
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      if (depth >= MAX_FOLDER_DEPTH) { tooDeep.push(rel(sub)); continue; }   // reported by the loader, not read
      folders.push(rel(sub));
      walk(sub, depth + 1);
    }
  };
  if (existsSync(root)) walk(root, 0);
  return { files, folders, tooDeep };
}

function loadChecked<T>(file: string, schema: SchemaName, problems: string[], label: string, fix?: (d: any) => void): T | undefined {
  const r = cachedRead<T>(file, schema, fix);
  for (const m of r.errs) problems.push(`${label}: ${m}`);
  return r.data;
}

/** What an endpoint looked like after its $refs were followed, kept while neither the file nor the shared schemas change. */
const resolvedMemo = new Map<string, { gen: number; epoch: string; has: boolean; ep: Endpoint; issues: string[]; secrets: string[] }>();

const DEFAULT_ENDPOINT_KB = 30;
const DEFAULT_WORKSPACE_KB = 400;

export function loadWorkspace(root: string): LoadedWorkspace {
  const t0 = performance.now();
  beginLoad();
  try { return load(root); } finally { sweep(root); for (const k of resolvedMemo.keys()) if (k.startsWith(root + sep) && !seenFiles.has(k)) resolvedMemo.delete(k); endLoad(performance.now() - t0); }
}

function load(root: string): LoadedWorkspace {
  const problems: string[] = [];
  const warnings: string[] = [];
  const metaFile = join(root, "apistack.yaml");
  if (!existsSync(metaFile)) throw new Error(`Not a workspace (no apistack.yaml): ${root}`);
  const meta = loadChecked<WorkspaceMeta>(metaFile, "workspace", problems, "apistack.yaml", (d) => { for (const e of d.environments) e.id ??= slugify(e.name); });
  if (!meta) throw new Error(`Invalid apistack.yaml:\n${problems.join("\n")}`);
  const ids = new Set<string>();
  for (const e of meta.environments) {
    if (!e.id) problems.push(`apistack.yaml: environment "${e.name}" needs an id (letters or digits in its name, or an explicit id)`);
    else if (ids.has(e.id)) problems.push(`apistack.yaml: duplicate environment id "${e.id}"`);
    ids.add(e.id);
  }

  const endpointKb = meta.limits?.endpoint_file_kb ?? DEFAULT_ENDPOINT_KB;
  const workspaceKb = meta.limits?.workspace_kb ?? DEFAULT_WORKSPACE_KB;
  const kb = (n: number) => Math.round(n / 1024);
  const collections: LoadedCollection[] = [];
  const colRoot = join(root, "collections");
  if (existsSync(colRoot)) {
    for (const name of readdirSync(colRoot).sort()) {
      const dir = join(colRoot, name);
      if (!statSync(dir).isDirectory()) continue;
      const cmeta = loadChecked<Collection>(join(dir, "collection.yaml"), "collection", problems, `${name}/collection.yaml`);
      if (!cmeta) continue;
      if (cmeta.name !== name) problems.push(`${name}/collection.yaml: name "${cmeta.name}" does not match folder "${name}"`);
      const endpoints: Endpoint[] = [];
      const raw: Record<string, Endpoint> = {};
      let epoch: string | undefined;   // looked up once per collection, and only when some endpoint has a $ref
      const seen = new Set<string>();
      const folders: Record<string, string> = {};
      const epRoot = join(dir, "endpoints");
      const found = walkEndpoints(epRoot);
      // The sidebar and the write routes only accept these names and this depth, so say so rather than show a folder nothing can be done with.
      for (const p of found.folders) if (p.split("/").some((seg) => !/^[a-z0-9][a-z0-9_-]*$/.test(seg))) problems.push(`${name}/endpoints/${p}: folder names use lowercase letters, digits, - and _ only`);
      for (const p of found.tooDeep) problems.push(`${name}/endpoints/${p}: folders are read up to ${MAX_FOLDER_DEPTH} levels deep; this one and what is in it are ignored`);
      for (const { file: f, folder } of found.files) {
        const label = `${name}/endpoints/${folder ? folder + "/" : ""}${f.split(/[\\/]/).pop()}`;
        const read = cachedRead<Endpoint>(f, "endpoint");
        for (const m of read.errs) problems.push(`${label}: ${m}`);
        const rawEp = read.data;
        if (!rawEp) continue;
        stats().endpointBytes += read.size;
        if (read.size > endpointKb * 1024) warnings.push(`${label}: ${kb(read.size)} KB, over the ${endpointKb} KB limit for one endpoint file. Big schemas repeated across endpoints belong in schemas/*.json with $ref (try: apistack schemas dedupe --collection ${name}).`);
        let m = resolvedMemo.get(f);
        if (!m || m.gen !== read.gen || (m.has && m.epoch !== (epoch ??= schemasEpoch(dir)))) {
          const issues: string[] = [];
          const has = hasRef(rawEp);
          const ep = has ? resolveEndpoint(rawEp, dir, (epoch ??= schemasEpoch(dir)), issues) : rawEp;
          m = { gen: read.gen, epoch: has ? epoch! : "", has, ep, issues, secrets: exampleSecrets(rawEp) };
          resolvedMemo.set(f, m);
        }
        for (const i of m.issues) problems.push(`${label}: ${i}`);
        if (m.secrets.length) warnings.push(exampleSecretWarning(label, m.secrets));
        const ep = m.ep;
        if (seen.has(ep.id)) problems.push(`${label}: duplicate endpoint id "${ep.id}"`);
        seen.add(ep.id);
        endpoints.push(ep);
        raw[ep.id] = rawEp;
        folders[ep.id] = folder;
      }
      collections.push({ meta: cmeta, endpoints, raw, folders, folderList: found.folders });
    }
  }

  // The human orders collections by dragging; ties and unordered collections fall back to name.
  collections.sort((a, b) => (a.meta.order ?? 1e9) - (b.meta.order ?? 1e9) || a.meta.name.localeCompare(b.meta.name));

  const flows: Flow[] = [];
  for (const f of listYaml(join(root, "flows"))) {
    const fl = loadChecked<Flow>(f, "flow", problems, `flows/${f.split(/[\\/]/).pop()}`);
    if (fl) flows.push(fl);
  }

  // Cross-file checks that JSON Schema cannot express.
  for (const fl of flows) {
    for (const st of fl.steps) {
      const [cn, eid] = st.endpoint.split("/");
      const ep = collections.find((c) => c.meta.name === cn)?.endpoints.find((e) => e.id === eid);
      if (!ep) problems.push(`flow ${fl.id}: step ${st.id} references unknown endpoint ${st.endpoint}`);
      else if (ep.role === "login") problems.push(`flow ${fl.id}: step ${st.id} uses a login endpoint; flows use the auth profile instead`);
    }
  }
  for (const c of collections) {
    if (c.meta.environment && !meta.environments.some((e) => e.id === c.meta.environment)) problems.push(`${c.meta.name}: environment "${c.meta.environment}" does not exist`);
    for (const [pn, p] of Object.entries(c.meta.auth_profiles ?? {})) {
      if (p.auth_from) {
        const [sc, sp] = p.auth_from.split("/");
        const src = collections.find((x) => x.meta.name === sc)?.meta.auth_profiles?.[sp];
        if (!src) problems.push(`${c.meta.name}: auth profile ${pn} borrows from ${p.auth_from}, which does not exist`);
        else if (src.auth_from) problems.push(`${c.meta.name}: auth profile ${pn} borrows from ${p.auth_from}, which itself borrows; only one level is allowed`);
      }
      if (p.login_endpoint && !c.endpoints.some((e) => e.id === p.login_endpoint && e.role === "login")) {
        problems.push(`${c.meta.name}: auth profile ${pn} points to ${p.login_endpoint}, which is not an endpoint with role: login`);
      }
    }
  }

  const inbox: InboxItem[] = [];
  for (const f of listYaml(join(root, "inbox"))) {
    const it = loadChecked<InboxItem>(f, "inbox-item", problems, `inbox/${f.split(/[\\/]/).pop()}`);
    if (it) inbox.push(it);
  }

  if (stats().endpointBytes > workspaceKb * 1024) warnings.push(`Endpoint files add up to ${kb(stats().endpointBytes)} KB, over the ${workspaceKb} KB limit for a workspace. Every load reads them all; shared schemas in schemas/*.json cut that (try: apistack schemas dedupe).`);
  return { root, meta, collections, flows, inbox, problems, warnings };
}
