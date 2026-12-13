import { readDiscovery } from "../core/discovery.js";
import { keyMatches, removeMcpKey, writeMcpKey } from "../core/mcp-key.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertWorkspaceOutsideRepo } from "../core/guard.js";
import { DEFAULT_KEEP_DAYS } from "../core/history.js";
import { cleanUp } from "../core/payloads.js";
import { Service } from "../core/service.js";
import { KeyringSecretStore, MemorySecretStore, SwitchableSecretStore, type SecretStore } from "../core/secrets.js";
import { VaultSecretStore } from "../core/vault.js";
import type { RunInput } from "../core/runner.js";
import { loadUiPrefs, saveUiPrefs } from "../core/ui-prefs.js";
import { cleanVariable, listVariables, removeVariable, saveVariable, valueOf, isDynamic } from "../core/variables.js";
import { addWatch, clearWatches, declaredSecret, listWatches, recordRun, removeWatch, setPinned } from "../core/watch.js";
import { loadSettings, saveSettings, rememberWorkspace, vaultFile } from "../core/config.js";
import { canonicalWorkspace } from "../core/workspace-key.js";
import { mkdirSync, readdirSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { writeAtomic } from "../core/atomic.js";
import { announceUpdate, writeMarker, UPDATE_TYPE } from "../core/update-notice.js";
import { releases, releasesSince } from "../core/releases.js";
import { systemInfo } from "../core/service/feedback.js";

// One vault and one switchable store for the whole process, so an unlocked vault stays unlocked when another workspace is opened.
let vault: VaultSecretStore | null = null;
let memory: MemorySecretStore | null = null;
let managed: SwitchableSecretStore | null = null;
const exitHooked = new Set<string>();
export function storeFor(kind: "keychain" | "vault" | "memory" | undefined): SecretStore {
  vault ??= new VaultSecretStore(vaultFile());
  memory ??= new MemorySecretStore();
  return kind === "vault" ? vault : kind === "memory" ? memory : new KeyringSecretStore();
}
function managedStore(): SwitchableSecretStore {
  managed ??= new SwitchableSecretStore(storeFor(loadSettings().token_store));
  return managed;
}

const ENGINE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export interface Running {
  url: string;
  /** Token the browser UI holds. Exposed here for tests only. */
  uiToken: string;
  service: Service;
  close(): Promise<void>;
}

/**
 * Why a stable port: the browser keeps its saved UI state (held runs, folds, the selected endpoint) per origin; the theme is kept in the per-user ui.json instead, and the port is part of the origin.
 * A random port on every start meant all of it was lost on each restart or workspace switch. A port derived from the workspace path keeps
 * the property the server relies on (a different workspace is a different address, see PLAN section 23) and makes it the same address
 * every time. The range sits away from the ports the author's other tools use (4488, 5173, 8765, 8780, 8781).
 */
export const STABLE_PORT_BASE = 47000, STABLE_PORT_SPAN = 1000;
export function stablePortFor(workspace: string): number {
  const h = createHash("sha256").update(canonicalWorkspace(workspace)).digest();
  return STABLE_PORT_BASE + (h.readUInt32BE(0) % STABLE_PORT_SPAN);
}

export interface ServerOptions {
  workspace: string;
  /** A number, 0 for any free port (tests), or "stable" for the port derived from the workspace path. Default 0. */
  port?: number | "stable";
  secrets?: SecretStore;
  fetchImpl?: typeof fetch;
}

/** Read once at start, so it names the code that is running, not what an update has put on disk since. */
const VERSION: string = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
const AGENT_PATHS = new Set(["/api/workspace", "/api/agent/info", "/api/agent/endpoints", "/api/agent/endpoint", "/api/agent/search", "/api/agent/flows", "/api/agent/payloads", "/api/agent/payload", "/api/agent/recent", "/api/agent/inbox", "/api/agent/auth-status", "/api/agent/approval", "/api/agent/run", "/api/agent/observed", "/api/agent/inbox/resolve", "/api/agent/variables", "/api/agent/releases", "/api/agent/feedback"]);

class HttpError extends Error { constructor(public code: number, msg: string) { super(msg); } }

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const type = req.headers["content-type"] ?? "";
  // Requiring JSON means a plain HTML form on another site cannot submit to us (it cannot set this type).
  if (!type.toLowerCase().startsWith("application/json")) throw new HttpError(415, "Content-Type must be application/json");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 1_000_000) throw new HttpError(413, "Body too large");
    chunks.push(c as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { throw new HttpError(400, "Invalid JSON"); }
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v) throw new HttpError(400, `${name} is required`);
  return v;
};

/**
 * The one process that owns the runner, the approval gate and the secrets. MCP and the CLI are clients of it.
 * Binds to loopback only.
 *
 * Two API surfaces:
 *  - /api/agent/*  what an AI client can reach. No route here approves, logs in or sets a secret.
 *  - /api/ui/*     needs the UI session token, handed to the page we serve.
 * Honest limit: any process running as the same OS user can fetch "/" and read the token, so this separates
 * roles, it does not defeat a hostile local process. Pair it with deny rules on the agent's tools.
 */
export function startServer(opts: ServerOptions): Promise<Running> {
  assertWorkspaceOutsideRepo(opts.workspace, ENGINE_ROOT);
  announceUpdate(opts.workspace);
  const store: SecretStore = opts.secrets ?? managedStore();
  const canSwitchStore = !opts.secrets;   // tests and the demo bring their own store
  const service = new Service({ workspaceRoot: opts.workspace, secrets: store, fetchImpl: opts.fetchImpl });
  // Expired history and trash go when the server starts, and once a day while it stays up.
  const expire = () => { try { cleanUp(opts.workspace, service.ws().meta.history?.keep_days ?? DEFAULT_KEEP_DAYS); } catch (e) { console.error(`History was not cleaned up: ${(e as Error).message}`); } };
  expire();
  const daily = setInterval(expire, 86_400_000);
  daily.unref();
  const uiToken = randomBytes(24).toString("hex");
  let origin = "";
  let hostPort = 0;
  const discovery = join(opts.workspace, ".apistack-server.json");
  let mcpKey = "";   // set once the server is listening
  const close = () => new Promise<void>((r) => { clearInterval(daily); try { rmSync(discovery, { force: true }); } catch { /* ignore */ } removeMcpKey(opts.workspace); server.closeAllConnections(); server.close(() => r()); });

  const tokenOk = (req: IncomingMessage) => {
    const got = Buffer.from(String(req.headers["x-apistack-token"] ?? ""));
    const want = Buffer.from(uiToken);
    return got.length === want.length && timingSafeEqual(got, want);
  };

  const server: Server = createServer(async (req, res) => {
    const send = (code: number, body: unknown, type = "application/json") => {
      res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    try {
      // DNS rebinding: a web page can point its own hostname at 127.0.0.1. Only accept our own host names.
      const host = String(req.headers.host ?? "");
      if (host !== `127.0.0.1:${hostPort}` && host !== `localhost:${hostPort}`) throw new HttpError(403, "Bad Host header");

      const u = new URL(req.url ?? "/", origin);
      const path = u.pathname;
      const method = req.method ?? "GET";
      const q = (k: string) => u.searchParams.get(k) ?? "";

      if (path === "/" && method === "GET") {
        const html = readFileSync(join(ENGINE_ROOT, "web", "index.html"), "utf8").replace("__UI_TOKEN__", uiToken);
        // The page holds the UI token, so it must only run our own scripts. CodeMirror injects <style> elements, hence the style allowance.
        res.setHeader("content-security-policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
        return send(200, html, "text/html; charset=utf-8");
      }
      if (path === "/api/health" && method === "GET") return send(200, { ok: true });

      // The person's answer from their MCP client's own dialog. Not an agent route (the agent has no key) and not a UI route (no page token): only the MCP
      // server of this user holds the key. It decides an approval that exists and is pending, bound to its hash, and returns the record, never the run.
      if (path.startsWith("/api/mcp/")) {
        if (method !== "POST" || !mcpKey || !keyMatches(mcpKey, req.headers["x-apistack-mcp-key"])) throw new HttpError(401, "unauthorized");
        const b = await readJson(req);
        if (path !== "/api/mcp/approvals/decide") throw new HttpError(404, "not found");
        const decision = str(b.decision, "decision");
        if (decision !== "approve" && decision !== "deny") throw new HttpError(400, "bad decision");
        const a = await service.decideFromChat(str(b.id, "id"), str(b.snapshot_hash, "snapshot_hash"), decision, str(b.client, "client"));
        return send(200, { id: a.id, status: a.status, run_id: a.run_id, error: a.error, decided_via: a.decided_via });
      }
      // The saved appearance, as a script that runs before first paint (theme-init.js reads what it writes), so there is no flash and no fetch race.
      // It holds appearance only (see core/ui-prefs.ts), so it needs no token.
      if (path === "/ui-prefs.js" && method === "GET") {
        const json = JSON.stringify(loadUiPrefs()).replace(/</g, "\\u003c");
        res.setHeader("cross-origin-resource-policy", "same-origin");   // another website must not be able to load this with a <script> tag
        return send(200, `globalThis.__apistackPrefs=${json};`, "text/javascript; charset=utf-8");
      }

      // Static UI files. Nothing secret is in web/, so no token is needed; the path is confined to web/.
      if (method === "GET" && (path === "/favicon.svg" || path.startsWith("/css/") || path.startsWith("/js/") || path.startsWith("/vendor/"))) {
        const webRoot = join(ENGINE_ROOT, "web");
        const file = normalize(join(webRoot, decodeURIComponent(path)));
        if (!file.startsWith(webRoot + sep) || !existsSync(file) || !statSync(file).isFile()) return send(404, { error: "not found" });
        const types: Record<string, string> = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };
        return send(200, readFileSync(file, "utf8"), types[extname(file)] ?? "text/plain; charset=utf-8");
      }

      // ---- agent surface ----
      if (path.startsWith("/api/agent/") || path === "/api/workspace") {
        const route = `${method} ${path}`;
        switch (route) {
          case "GET /api/workspace": case "GET /api/agent/info": {
            const i = service.info();
            const update = service.inboxList().find((x) => x.type === UPDATE_TYPE)?.payload as { from?: string; to?: string } | undefined;
            return send(200, { ...i, inbox: i.inbox_waiting, version: VERSION, ...(update ? { tool_update: { from: update.from, to: update.to } } : {}) });
          }
          case "POST /api/agent/feedback": { const b = await readJson(req); return send(200, await service.writeFeedback(b)); }
          case "GET /api/agent/releases": return send(200, releasesSince(q("since") || undefined));
          case "GET /api/agent/endpoints": return send(200, service.listEndpoints(q("collection") || undefined));
          case "GET /api/agent/endpoint": { const e = service.getEndpoint(q("collection"), q("id")); if (!e) return send(404, { error: "not found" });
            // An example kept as a payload stands in for the ones written in the file.
            const ex = service.exampleRequest(q("collection"), q("id"), true);
            return send(200, { card: e.card, endpoint: ex ? { ...e.endpoint, examples: [ex.request] } : e.endpoint }); }
          case "GET /api/agent/search": return send(200, service.searchEndpoints(q("q")));
          case "GET /api/agent/flows": return send(200, service.listFlows());
          case "GET /api/agent/payloads": return send(200, service.agentListPayloads(q("collection"), q("endpoint")));
          case "GET /api/agent/payload": return send(200, service.agentGetPayload(q("collection"), q("endpoint"), q("id"), q("number") ? Number(q("number")) : undefined));
          case "POST /api/agent/payload": { const b = await readJson(req); return send(200, service.agentSavePayload({ ...b, collection: str(b.collection, "collection"), endpoint: str(b.endpoint, "endpoint") })); }
          case "GET /api/agent/recent": return send(200, service.recentChanges({ since: q("since") || undefined, limit: q("limit") ? Number(q("limit")) : undefined }));
          case "GET /api/agent/inbox": return send(200, service.inboxList(q("all") === "1"));
          case "GET /api/agent/variables": {
            // Read only. A dynamic variable has no stored value: the one shown is a fresh sample, and it changes on every read.
            const env = q("env");
            return send(200, listVariables(opts.workspace).filter((v) => !env || v.scope === "global" || v.env === env).map((v) => ({ name: v.name, scope: v.scope, env: v.env, kind: v.kind, dynamic: isDynamic(v.kind), value: valueOf(v) })));
          }
          case "GET /api/agent/auth-status": return send(200, await service.authStatus());
          case "GET /api/agent/observed": return send(200, service.observedView(q("collection"), q("id")));
          case "GET /api/agent/approval": return send(200, service.loadApproval(q("id")));
          case "GET /api/agent/run": { const r = service.getRun(q("id")); return r ? send(200, r) : send(404, { error: "not found" }); }
          case "POST /api/agent/inbox/resolve": {
            const b = await readJson(req);
            const status = str(b.status, "status");
            if (!["seen", "done", "dismissed", "needs_human"].includes(status)) throw new HttpError(400, "bad status");
            return send(200, service.inboxResolve(str(b.id, "id"), status as "done", typeof b.note === "string" ? b.note : ""));
          }
          case "POST /api/agent/run": {
            const b = await readJson(req);
            return send(200, await service.agentRequestRun({ collection: str(b.collection, "collection"), endpoint: str(b.endpoint, "endpoint"), env: str(b.env, "env"), input: b.input as RunInput["input"] }));
          }
        }
        return send(AGENT_PATHS.has(path) ? 405 : 404, { error: AGENT_PATHS.has(path) ? "method not allowed" : "not found" });
      }

      // ---- UI surface ----
      if (path.startsWith("/api/ui/")) {
        if (!tokenOk(req)) throw new HttpError(401, "UI session token required");
        const o = req.headers.origin;
        if (o && o !== origin && o !== `http://localhost:${hostPort}`) throw new HttpError(403, "Bad Origin");
        const route = `${method} ${path}`;
        switch (route) {
          case "GET /api/ui/ui-prefs": return send(200, loadUiPrefs());
          case "PUT /api/ui/ui-prefs": return send(200, saveUiPrefs(await readJson(req)));
          case "GET /api/ui/approvals/history": return send(200, service.approvalHistory());
          case "GET /api/ui/approvals": return send(200, await service.approvalViews(q("status") ? (q("status") as "pending") : undefined, q("all") ? undefined : 7));
          case "GET /api/ui/auth-status": return send(200, await service.authStatus());
          case "GET /api/ui/login-fields": {
            const w = service.ws();
            const c = w.collections.find((x) => x.meta.name === q("collection"));
            const p = c?.meta.auth_profiles?.[q("profile")];
            const ep = c?.endpoints.find((e) => e.id === p?.login_endpoint);
            const props = (ep?.request as { body?: { schema?: { properties?: Record<string, unknown> } } } | undefined)?.body?.schema?.properties ?? {};
            return send(200, { fields: Object.keys(props), type: p?.type ?? null });
          }
          case "POST /api/ui/approvals/approve": return send(200, await service.humanApprove(str((await readJson(req)).id, "id")));
          case "POST /api/ui/approvals/deny-all": {
            const { ids } = await readJson(req);
            if (!Array.isArray(ids) || !ids.every((i) => typeof i === "string")) throw new HttpError(400, "ids must be a list of strings");
            return send(200, service.humanDenyAll(ids as string[]));
          }
          case "POST /api/ui/approvals/deny": return send(200, service.humanDeny(str((await readJson(req)).id, "id")));
          case "POST /api/ui/login": {
            const b = await readJson(req);
            const fields = Object.fromEntries(Object.entries((b.fields ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
            return send(200, await service.humanLogin(str(b.collection, "collection"), str(b.profile, "profile"), str(b.env, "env"), fields));
          }
          case "POST /api/ui/secret": { const b = await readJson(req); const r = await service.humanSetStaticSecret(str(b.collection, "collection"), str(b.profile, "profile"), str(b.env, "env"), str(b.value, "value"), { expires_in_minutes: typeof b.expires_in_minutes === "number" ? b.expires_in_minutes : undefined }); return send(200, { ok: true, ...r }); }
          case "GET /api/ui/settings": return send(200, { workspace: opts.workspace, recent: loadSettings().recent_workspaces.filter((p) => canonicalWorkspace(p) !== canonicalWorkspace(opts.workspace)), storage: { kind: store.kind ?? "keychain", locked: store.isLocked?.() ?? false, can_reveal: service.canRevealToken(), vault_exists: canSwitchStore ? vault!.exists() : false, can_switch: canSwitchStore }, problems: service.ws().problems, warnings: service.ws().warnings, history_keep_days: service.ws().meta.history?.keep_days ?? 90 });
          case "POST /api/ui/token-store/set": {
            if (!canSwitchStore) throw new HttpError(400, "This session uses a fixed token store.");
            const kind = str((await readJson(req)).kind, "kind");
            if (kind !== "keychain" && kind !== "vault" && kind !== "memory") throw new HttpError(400, "kind must be keychain, vault or memory");
            managedStore().current = storeFor(kind);
            saveSettings({ ...loadSettings(), token_store: kind === "keychain" ? undefined : kind });
            service.audit.write({ type: "token_store_changed", actor: "human", kind });
            return send(200, { ok: true });
          }
          case "POST /api/ui/vault/create": { if (!canSwitchStore) throw new HttpError(400, "Not available in this session."); vault!.create(str((await readJson(req)).passphrase, "passphrase")); service.audit.write({ type: "vault_created", actor: "human" }); return send(200, { ok: true }); }
          case "POST /api/ui/vault/unlock": { if (!canSwitchStore) throw new HttpError(400, "Not available in this session."); try { vault!.unlock(str((await readJson(req)).passphrase, "passphrase")); } catch (e) { throw new HttpError(400, (e as Error).message); } service.audit.write({ type: "vault_unlocked", actor: "human" }); return send(200, { ok: true }); }
          case "POST /api/ui/token/reveal": { const b = await readJson(req); return send(200, { value: await service.humanRevealToken(str(b.collection, "collection"), str(b.profile, "profile"), str(b.env, "env")) }); }
          case "POST /api/ui/vault/lock": { vault?.lock(); service.audit.write({ type: "vault_locked", actor: "human" }); return send(200, { ok: true }); }
          case "POST /api/ui/workspace/open": {
            // Never switches in place: a new server (new port, new UI token) takes over and this one closes, so an AI client
            // that already resolved this server's address fails loudly instead of quietly acting on another workspace.
            const b = await readJson(req);
            const target = resolvePath(str(b.path, "path"));
            if (canonicalWorkspace(target) === canonicalWorkspace(opts.workspace)) return send(200, { status: "same", url: origin });
            if (!existsSync(target) || !statSync(target).isDirectory()) throw new HttpError(400, "That folder does not exist.");
            assertWorkspaceOutsideRepo(target, ENGINE_ROOT);
            if (!existsSync(join(target, "apistack.yaml"))) {
              const entries = readdirSync(target).filter((n) => n !== ".DS_Store");
              if (entries.length) throw new HttpError(400, "That folder has files in it but is not an apistack workspace (no apistack.yaml). Pick an empty folder or an existing workspace.");
              if (b.create !== true) return send(200, { status: "needs_create", path: target });
              mkdirSync(join(target, "collections"), { recursive: true }); mkdirSync(join(target, "inbox"), { recursive: true });
              writeMarker(target);
              writeAtomic(join(target, "apistack.yaml"), `schema_version: 1\nname: ${JSON.stringify(target.split(sep).pop() || "workspace")}\nenvironments:\n  - { id: dev, name: dev, color: teal }\n  - { id: staging, name: staging, color: orange }\n  - { id: production, name: production, color: red, production: true }\n`, "utf8");
            }
            const next = await startServer({ ...opts, workspace: target, port: "stable" });
            rememberWorkspace(target);
            setTimeout(() => { void close(); }, 800);
            return send(200, { status: "opened", url: next.url });
          }
          case "POST /api/ui/logout": { const b = await readJson(req); await service.humanLogout(str(b.collection, "collection"), str(b.profile, "profile"), str(b.env, "env")); return send(200, { ok: true }); }

          // ---- docs ----
          case "GET /api/ui/feedback": return send(200, { ...(await service.feedbackNotes()), system: systemInfo() });
          case "GET /api/ui/feedback/source": return send(200, service.humanFeedbackSource(q("id")));
          case "POST /api/ui/feedback/save": return send(200, service.humanSaveFeedback(await readJson(req)));
          case "POST /api/ui/feedback/delete": {
            const b = await readJson(req);
            if (!Array.isArray(b.ids) || !b.ids.every((x) => typeof x === "string")) throw new HttpError(400, "ids must be a list");
            return send(200, service.humanDeleteFeedback(b.ids as string[]));
          }
          case "GET /api/ui/about": {
            const p = JSON.parse(readFileSync(join(ENGINE_ROOT, "package.json"), "utf8")) as { version: string; description: string; author?: string; license?: string };
            return send(200, { name: "apistack", version: p.version, description: p.description, author: p.author, license: p.license, source: "https://github.com/klambox/apistack", latest: releases()[0] });
          }
          case "GET /api/ui/collections": return send(200, await service.uiCollections());
          case "GET /api/ui/payload-scope": return send(200, service.humanPayloadScope(q("collection"), q("folder")));
          case "GET /api/ui/payload-index": return send(200, service.humanPayloadIndex());
          case "GET /api/ui/payload/marks": return send(200, service.humanPayloadMarks(q("collection"), q("endpoint")));
          case "GET /api/ui/payloads": return send(200, service.humanPayloads(q("collection"), q("endpoint")));
          case "GET /api/ui/history/response": return send(200, service.humanHistoryResponse(q("collection"), q("endpoint"), q("id")));
          case "POST /api/ui/history/delete": { const b = await readJson(req); return send(200, service.humanDeleteHistory(str(b.collection, "collection"), str(b.endpoint, "endpoint"), str(b.id, "id"))); }
          case "POST /api/ui/history-keep": { const b = await readJson(req); return send(200, service.humanSaveHistoryKeep(Number(b.days))); }
          case "POST /api/ui/payload/save": { const b = await readJson(req); return send(200, service.humanSavePayload({ ...b, collection: str(b.collection, "collection"), endpoint: str(b.endpoint, "endpoint") })); }
          case "POST /api/ui/payload/match": { const b = await readJson(req); return send(200, service.humanMatchPayload(str(b.collection, "collection"), str(b.endpoint, "endpoint"), b.request)); }
          case "POST /api/ui/payload/renumber": { const b = await readJson(req); return send(200, service.humanRenumberPayload(str(b.collection, "collection"), str(b.endpoint, "endpoint"), str(b.id, "id"))); }
          case "POST /api/ui/payload/example": { const b = await readJson(req); return send(200, service.humanSetExample(str(b.collection, "collection"), str(b.endpoint, "endpoint"), str(b.id, "id"), b.on !== false)); }
          case "POST /api/ui/examples/move": {
            const b = await readJson(req);
            return send(200, service.humanMoveExamples({ collection: typeof b.collection === "string" ? b.collection : undefined, endpoint: typeof b.endpoint === "string" ? b.endpoint : undefined, dry_run: b.dry_run === true }));
          }
          case "POST /api/ui/payload/delete": { const b = await readJson(req); return send(200, service.humanDeletePayload(str(b.collection, "collection"), str(b.endpoint, "endpoint"), str(b.id, "id"))); }
          case "GET /api/ui/endpoint": {
            const e = service.getEndpoint(q("collection"), q("id"));
            if (!e) return send(404, { error: "not found" });
            const ex = service.exampleRequest(q("collection"), q("id"), false);
            const endpoint = ex ? { ...e.endpoint, examples: [ex.request] } : e.endpoint;   // `raw` stays what the file says
            return send(200, { endpoint, ...(e.raw === endpoint ? {} : { raw: e.raw }), ...(ex ? { example_payload: { id: ex.id, name: ex.name } } : {}), ...service.endpointSource(q("collection"), q("id")) });
          }
          case "POST /api/ui/endpoint/save": { const b = await readJson(req); return send(200, service.humanSaveEndpoint(str(b.collection, "collection"), b.endpoint, str(b.base_hash, "base_hash"))); }
          case "POST /api/ui/endpoint/patch": {
            const b = await readJson(req);
            if (!b.patch || typeof b.patch !== "object" || Array.isArray(b.patch)) throw new HttpError(400, "patch must be an object");
            return send(200, service.humanPatchEndpoint(str(b.collection, "collection"), str(b.id, "id"), b.patch as Record<string, unknown>, str(b.base_hash, "base_hash")));
          }
          case "POST /api/ui/endpoint/create": {
            const b = await readJson(req);
            const bodyKinds = ["none", "json", "multipart", "urlencoded"];
            if (b.body !== undefined && !bodyKinds.includes(b.body as string)) throw new HttpError(400, "body must be none, json, multipart or urlencoded");
            return send(200, service.humanCreateEndpoint(str(b.collection, "collection"), {
              id: str(b.id, "id"), method: str(b.method, "method") as "GET", path: str(b.path, "path"), summary: typeof b.summary === "string" ? b.summary : undefined,
              folder: typeof b.folder === "string" ? b.folder : undefined,
              body: b.body as "none" | undefined, login: b.login === true, no_prefix: b.no_prefix === true, wire_login: b.wire_login === true,
            }));
          }
          case "POST /api/ui/endpoint/move": {
            const b = await readJson(req);
            return send(200, service.humanMoveEndpoint(str(b.collection, "collection"), str(b.id, "id"), typeof b.folder === "string" ? b.folder : "", str(b.base_hash, "base_hash")));
          }
          case "POST /api/ui/folder/create": { const b = await readJson(req); return send(200, service.humanCreateFolder(str(b.collection, "collection"), str(b.folder, "folder"))); }
          case "POST /api/ui/folder/delete": { const b = await readJson(req); return send(200, service.humanDeleteFolder(str(b.collection, "collection"), str(b.folder, "folder"), b.with_endpoints === true)); }
          case "POST /api/ui/endpoint/delete": {
            const b = await readJson(req);
            return send(200, service.humanDeleteEndpoint(str(b.collection, "collection"), str(b.id, "id"), str(b.base_hash, "base_hash")));
          }
          case "POST /api/ui/collections/create": {
            const b = await readJson(req);
            const opt = (k: string) => (typeof b[k] === "string" && b[k] ? (b[k] as string) : undefined);
            return send(200, service.humanCreateCollection({ title: opt("title"), name: opt("name"), description: opt("description"), environment: opt("environment"), base_path: opt("base_path"), share_login: b.share_login === true }));
          }
          case "POST /api/ui/environments/save": {
            const b = await readJson(req);
            if (!Array.isArray(b.environments)) throw new HttpError(400, "environments must be a list");
            const list = (b.environments as Record<string, unknown>[]).map((e) => {
              if (typeof e?.name !== "string" || !e.name.trim()) throw new HttpError(400, "Every environment needs a name");
              const o = (k: string) => (typeof e[k] === "string" ? (e[k] as string) : undefined);
              return { id: o("id"), name: e.name, color: o("color"), url: o("url"), hidden: e.hidden === true, production: e.production === true };
            });
            return send(200, await service.humanSaveEnvironments(list, str(b.base_hash, "base_hash")));
          }
          case "POST /api/ui/collections/update": {
            const b = await readJson(req);
            const patch = (b.patch ?? {}) as { title?: string; description?: string; share_login?: boolean };
            if (patch.share_login !== undefined && typeof patch.share_login !== "boolean") throw new HttpError(400, "share_login must be true or false");
            if (patch.title !== undefined && typeof patch.title !== "string") throw new HttpError(400, "title must be text");
            service.humanUpdateCollection(str(b.name, "name"), patch);
            return send(200, { ok: true });
          }
          case "POST /api/ui/collections/reorder": {
            const b = await readJson(req);
            if (!Array.isArray(b.names) || !b.names.every((n) => typeof n === "string")) throw new HttpError(400, "names must be a list of strings");
            service.humanReorderCollections(b.names as string[]);
            return send(200, { ok: true });
          }
          case "POST /api/ui/inbox/dismiss-all": {
            const { ids } = await readJson(req);
            if (ids !== undefined && !(Array.isArray(ids) && ids.every((i) => typeof i === "string"))) throw new HttpError(400, "ids must be a list of strings");
            return send(200, service.inboxDismissAll(ids as string[] | undefined));
          }
          case "POST /api/ui/inbox/resolve": {
            const b = await readJson(req);
            const status = str(b.status, "status");
            if (!["seen", "done", "dismissed", "needs_human"].includes(status)) throw new HttpError(400, "bad status");
            return send(200, service.inboxResolve(str(b.id, "id"), status as "done", typeof b.note === "string" ? b.note : "", "human"));
          }
          case "GET /api/ui/run-file": {
            const f = service.humanRunFile(q("id"));
            if (!f) return send(404, { error: "That file is no longer available. Run the request again." });
            const name = (f.filename ?? `response-${q("id")}`).replace(/[^\w.\- ]+/g, "_");
            res.writeHead(200, { "content-type": f.content_type || "application/octet-stream", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-length": f.bytes.length });
            return void res.end(f.bytes);
          }
          case "GET /api/ui/run-full": {
            // The whole masked response of a run you made, when it was cut for display. Token-guarded like every UI route; the agent has no route to it.
            const t = service.humanFullResponse(q("id"));
            if (t === undefined) return send(404, { error: "The whole response is no longer available. Run the request again." });
            res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
            return void res.end(t);
          }
          case "GET /api/ui/last-run": return send(200, service.lastRun(q("collection"), q("id"), q("env")) ?? null);
          case "POST /api/ui/validate": { const b = await readJson(req); return send(200, service.validatePart(str(b.collection, "collection"), str(b.id, "id"), str(b.part, "part"), b.value)); }
          case "GET /api/ui/observed": return send(200, service.observedView(q("collection"), q("id")));
          case "POST /api/ui/observed/promote": {
            const b = await readJson(req);
            const paths = b.paths === "all" ? "all" : Array.isArray(b.paths) ? (b.paths as string[]) : [];
            return send(200, service.humanPromote(str(b.collection, "collection"), str(b.id, "id"), str(b.part, "part"), paths));
          }
          case "POST /api/ui/run": {
            const b = await readJson(req);
            const r = await service.humanRun({ collection: str(b.collection, "collection"), endpoint: str(b.endpoint, "endpoint"), env: str(b.env, "env"), input: b.input as RunInput["input"] });
            // Watched parameters learn their last value from runs the human makes here (input and body are already redacted).
            try { recordRun(opts.workspace, { collection: r.collection, endpoint: r.endpoint, env: r.env, input: r.input, body: r.body, status: r.status, at: r.at, id: r.id, truncated: r.truncated }); } catch { /* a watch problem never fails a run */ }
            return send(200, r);
          }
          case "GET /api/ui/variables": return send(200, listVariables(opts.workspace));
          case "POST /api/ui/variable/save": {
            const b = await readJson(req);
            try { return send(200, saveVariable(opts.workspace, b, typeof b.replace_id === "string" ? b.replace_id : undefined)); } catch (e) { throw new HttpError(400, (e as Error).message); }
          }
          case "POST /api/ui/variable/remove": { const b = await readJson(req); return send(200, { removed: removeVariable(opts.workspace, str(b.id, "id")) }); }
          case "POST /api/ui/variable/preview": { const b = await readJson(req); try { const v = cleanVariable({ name: "preview", kind: b.kind, options: b.options }); return send(200, { value: valueOf(v) }); } catch (e) { throw new HttpError(400, (e as Error).message); } }
          case "POST /api/ui/variable/generate": { const b = await readJson(req); const v = listVariables(opts.workspace).find((x) => x.id === str(b.id, "id")); if (!v) throw new HttpError(404, "No such variable"); return send(200, { value: valueOf(v) }); }
          case "GET /api/ui/watches": return send(200, listWatches(opts.workspace));
          case "POST /api/ui/watch/add": {
            const b = await readJson(req);
            const collection = str(b.collection, "collection"), endpoint = str(b.endpoint, "endpoint"), env = str(b.env, "env");
            if (!service.knows(collection, endpoint, env)) throw new HttpError(404, "Unknown endpoint or environment");
            const def = service.ws().collections.find((c) => c.meta.name === collection)?.endpoints.find((e) => e.id === endpoint);
            if (b.root === "request" && typeof b.path === "string" && declaredSecret(def?.request, b.path)) throw new HttpError(400, "A field declared as a secret cannot be watched");
            const last = service.latestHumanRun(collection, endpoint, env);
            try { return send(200, addWatch(opts.workspace, { collection, endpoint, env, root: b.root, path: b.path }, last ? { input: last.input, body: last.body, status: last.status, at: last.at, run: last.id } : undefined)); }
            catch (e) { throw new HttpError(400, (e as Error).message); }
          }
          case "POST /api/ui/watch/pin": { const b = await readJson(req); const it = setPinned(opts.workspace, str(b.id, "id"), b.pinned === true); if (!it) throw new HttpError(404, "No such watch"); return send(200, it); }
          case "POST /api/ui/watch/remove": { const b = await readJson(req); return send(200, { removed: removeWatch(opts.workspace, str(b.id, "id")) }); }
          case "POST /api/ui/watch/clear": return send(200, { removed: clearWatches(opts.workspace) });
        }
        return send(404, { error: "not found" });
      }
      return send(404, { error: "not found" });
    } catch (e) {
      if (e instanceof HttpError) return send(e.code, { error: e.message });
      return send(500, { error: (e as Error).message });
    }
  });

  // "stable": try the derived port, then the next ones in the range (wrapping) when it is busy, and any free port as the last resort.
  const candidates = opts.port === "stable"
    ? [...Array.from({ length: 40 }, (_, i) => STABLE_PORT_BASE + ((stablePortFor(opts.workspace) - STABLE_PORT_BASE + i) % STABLE_PORT_SPAN)), 0]
    : [opts.port ?? 0];
  const listen = (port: number) => new Promise<void>((ok, fail) => {
    const onError = (e: NodeJS.ErrnoException) => fail(e);
    server.once("error", onError);
    server.listen(port, "127.0.0.1", () => { server.off("error", onError); ok(); });
  });
  return (async () => {
    for (let i = 0; i < candidates.length; i++) {
      try { await listen(candidates[i]); break; }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE" || i === candidates.length - 1) throw e; }
    }
    return new Promise<Running>((resolve) => {
      const addr = server.address();
      hostPort = typeof addr === "object" && addr ? addr.port : 0;
      origin = `http://127.0.0.1:${hostPort}`;
      mcpKey = writeMcpKey(opts.workspace);
      if (!exitHooked.has(opts.workspace)) { exitHooked.add(opts.workspace); process.on("exit", () => removeMcpKey(opts.workspace)); }   // once per workspace, however often the server restarts
      // Lets the MCP/CLI clients find a running server for this workspace. Never contains the UI token.
      const old = readDiscovery(opts.workspace);
      if (old && old.pid !== process.pid && old.stale) console.error(`apistack: replacing a stale .apistack-server.json (process ${old.pid} is not running).`);
      try { writeAtomic(discovery, JSON.stringify({ url: origin, pid: process.pid }), "utf8"); } catch { /* read-only workspace: clients must pass the URL */ }
      // Ctrl+C or a kill skips close(), so each server removes its own file (only if it still holds our pid) when the process exits. This also covers a workspace opened later from Settings.
      process.on("exit", () => { try { if (JSON.parse(readFileSync(discovery, "utf8")).pid === process.pid) rmSync(discovery, { force: true }); } catch { /* gone already */ } });
      rememberWorkspace(opts.workspace);
      resolve({ url: origin, uiToken, service, close });
    });
  })();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const workspace = process.env.APISTACK_WORKSPACE ?? process.argv[2];
  if (!workspace) {
    console.error("Usage: serve <workspace> (or set APISTACK_WORKSPACE)");
    process.exit(2);
  }
  startServer({ workspace, port: process.env.PORT ? Number(process.env.PORT) : "stable" }).then((r) => console.log(`apistack listening on ${r.url}`));
}
