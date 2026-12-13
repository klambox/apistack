import { responseLimit } from "../runner.js";
import { inputKeyProblem } from "../payload.js";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { redactText, redactValue } from "../redact.js";
import { applyCredential, resolveRequest, send, summarize, wireBody, type AuthProfile, type ResolvedRequest, type RunInput, type RunResult } from "../runner.js";
import type { Endpoint, LoadedWorkspace } from "../types.js";
import { writeAtomic } from "../atomic.js";
import { DEFAULT_KEEP_DAYS, dropResponse, ensureGitignore, normalizeRequest, readHistory, recordResponse, recordRun } from "../history.js";
import { isFormEndpoint } from "./shared.js";
import { SAFE_ID, MAX_RUNS, maskFormSecrets } from "./shared.js";
import type { Core } from "./core.js";
import type { Learning } from "./learning.js";

/** Sending a request and keeping its record. */
export class Runs {
  constructor(private core: Core, private learning: Learning) {}

  /** The human runs something directly from the UI. Being the human is the approval. Login endpoints go through humanLogin. */
  async humanRun(run: RunInput): Promise<RunResult> {
    const ctx = this.core.context(run);
    if (ctx.error !== undefined) throw new Error(ctx.error);
    if (ctx.ep.role === "login") throw new Error("Use the login form for login endpoints.");
    const shape = inputKeyProblem(ctx.ep, run.input);
    if (shape) throw new Error(shape);
    const req = resolveRequest(ctx.collection.meta, ctx.ep, ctx.env, run.input);
    const missing = await this.core.missingLogin(ctx.w, run.collection, req.profile, run.env);
    if (missing) throw new Error(missing.message);
    return this.execute(ctx.w, run, ctx.ep, req, "human");
  }


  async execute(w: LoadedWorkspace, run: RunInput, ep: Endpoint, req: ResolvedRequest, actor: "human" | "agent", approvalId?: string): Promise<RunResult> {
    const collection = w.collections.find((c) => c.meta.name === run.collection)!;
    const profile = req.profile ? (collection.meta.auth_profiles?.[req.profile] as AuthProfile | undefined) : undefined;
    const cred = req.profile ? await this.core.credential(w, run.collection, req.profile, run.env) : undefined;
    const applied = applyCredential(req, cred, profile);
    const secrets = await this.core.knownSecrets(w, run.collection);
    const id = randomUUID().slice(0, 8);
    const raw = await send(this.core.fetchImpl, req.method, applied.url, applied.headers, wireBody(req)).catch((e: Error) => {
      const sent = this.remember(w, run, ep, 0, actor, approvalId);   // a request that got no answer was still sent
      if (sent) this.keeping(run, () => dropResponse(this.core.o.workspaceRoot, run.collection, run.endpoint, sent));
      throw new Error(redactText(`Request failed: ${e.message}`, secrets));
    });
    const entry = this.remember(w, run, ep, raw.status, actor, approvalId);
    const result = summarize({ id, at: new Date().toISOString(), actor, approval_id: approvalId, collection: run.collection, endpoint: run.endpoint, env: run.env }, ep, { method: req.method, url: req.url, hadBody: req.body !== undefined || !!req.form }, raw, secrets, responseLimit(w.meta.limits?.response_chars));
    // What was sent, redacted, so "start from the last run" works without keeping a credential anywhere.
    result.input = maskFormSecrets(redactValue(run.input ?? {}, secrets), ep);
    // A file the human asked for stays in memory (a few at a time) so they can download it; the agent only sees its description.
    if (raw.bytes && actor === "human") { this.files.set(id, raw.bytes); while (this.files.size > 5) this.files.delete(this.files.keys().next().value as string); }
    // The whole response of a cut one stays in memory for the person who ran it (a few at a time, like a file); it is masked like everything else and is never written to runs/.
    if (result.full !== undefined && actor === "human") { this.fulls.set(id, result.full); while (this.fulls.size > 5) this.fulls.delete(this.fulls.keys().next().value as string); }
    const { text: asSent, full: _full, fullBody: _fullBody, ...stored } = result;   // the exact text is for the person who ran it; the stored copy is the agent-readable, redacted one
    writeAtomic(join(this.core.dir("runs"), `${id}.json`), JSON.stringify({ schema_version: 1, ...stored }, null, 2), "utf8");
    if (entry) this.keeping(run, () => recordResponse(this.core.o.workspaceRoot, run.collection, run.endpoint, entry, {
      at: stored.at, env: stored.env, status: stored.status, ms: stored.ms, content_type: stored.headers["content-type"], body: stored.body,
      truncated: stored.truncated, size: stored.size, shown: stored.shown, file: stored.file,
    }));
    this.pruneRuns();
    try { this.learning.learn(w, run, result.fullBody !== undefined ? { ...result, body: result.fullBody } : result, actor, secrets); } catch (e) { this.core.audit.write({ type: "learn_failed", actor: "system", endpoint: run.endpoint, message: (e as Error).message.slice(0, 200) }); }
    this.core.audit.write({ type: "run_executed", actor, run_id: id, approval_id: approvalId, collection: run.collection, endpoint: run.endpoint, env: run.env, status: result.status, ms: result.ms });
    if (actor === "human" && asSent !== undefined) return { ...stored, text: asSent };
    return stored;
  }


  private keeping(run: RunInput, work: () => void) {
    try { work(); } catch (e) { this.core.audit.write({ type: "history_failed", actor: "system", endpoint: run.endpoint, message: (e as Error).message.slice(0, 200) }); }
  }

  /** Keeps what was sent, before anything is masked. Losing history must never fail a run. Returns the entry's id. */
  private remember(w: LoadedWorkspace, run: RunInput, ep: Endpoint, status: number, actor: "human" | "agent", approvalId?: string): string | undefined {
    if (ep.role === "login") return;   // its request is a password
    try {
      const root = this.core.o.workspaceRoot;
      const first = !existsSync(join(root, "history"));
      const request = normalizeRequest(run.input, isFormEndpoint(ep));
      // Before the first file exists, so it is never outside .gitignore. Said once: the workspace may be a git repository that predates this.
      if (first && ensureGitignore(root)) this.core.notice("history.started", {}, "apistack now keeps what each run sent under history/, as sent. It was added to .gitignore because it can hold passwords.", undefined, "system");
      return recordRun(root, run.collection, run.endpoint, request, { at: new Date().toISOString(), status, env: run.env, actor, ...(approvalId ? { approval_id: approvalId } : {}) }, w.meta.history?.keep_days ?? DEFAULT_KEEP_DAYS);
    } catch (e) { this.core.audit.write({ type: "history_failed", actor: "system", endpoint: run.endpoint, message: (e as Error).message.slice(0, 200) }); }
  }


  private files = new Map<string, Buffer>();

  private fulls = new Map<string, string>();

  /** The whole masked response of a run this session's human made, when it was cut for display. Reading it is audited. */
  humanFullResponse(id: string): string | undefined {
    const text = this.fulls.get(id);
    if (text !== undefined) { const run = this.agentGetRun(id); this.core.audit.write({ type: "full_response_read", actor: "human", run_id: id, collection: run?.collection, endpoint: run?.endpoint, chars: text.length }); }
    return text;
  }

  /** The bytes of a file response from a run the human started this session. */
  humanRunFile(id: string): { bytes: Buffer; content_type: string; filename?: string } | undefined {
    const bytes = this.files.get(id); const run = this.agentGetRun(id);
    return bytes && run?.file ? { bytes, content_type: run.file.content_type, filename: run.file.filename } : undefined;
  }


  agentGetRun(id: string): RunResult | undefined {
    if (!SAFE_ID.test(id)) return undefined;
    const f = join(this.core.o.workspaceRoot, "runs", `${id}.json`);
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as RunResult) : undefined;
  }


  /**
   * Keeps the newest MAX_RUNS run files. Without a cap the folder grows forever and every "Last run" click would read all of it.
   * Checked every 25 writes, not every run, because it lists the folder. The audit log is never pruned: it is the long record.
   */
  private runWrites = 0;

  pruneRuns(max = MAX_RUNS, force = false): number {
    if (!force && ++this.runWrites % 25 !== 0) return 0;
    const dir = join(this.core.o.workspaceRoot, "runs");
    if (!existsSync(dir)) return 0;
    const files = readdirSync(dir).filter((n) => n.endsWith(".json")).map((n) => ({ n, m: statSync(join(dir, n)).mtimeMs })).sort((a, b) => b.m - a.m);
    const old = files.slice(max);
    for (const f of old) { try { rmSync(join(dir, f.n), { force: true }); } catch { /* a file in use is kept for the next pass */ } }
    return old.length;
  }


  // ---------- docs: try, last run, validation ----------
  humanLastRun(collection: string, endpoint: string, env: string): { input: unknown; at: string } | undefined {
    // History has the request as it was sent; the run records are masked and only stand in for runs made before history existed.
    try {
      const sent = readHistory(this.core.o.workspaceRoot, collection, endpoint, this.core.ws().meta.history?.keep_days ?? DEFAULT_KEEP_DAYS)
        .flatMap((e) => e.runs.filter((r) => r.env === env).map((r) => ({ input: e.request, at: r.at })))
        .sort((a, b) => b.at.localeCompare(a.at))[0];
      if (sent) return sent;
    } catch { /* an unknown name: the records below answer */ }
    const dir = join(this.core.o.workspaceRoot, "runs");
    if (!existsSync(dir)) return undefined;
    const files = readdirSync(dir).filter((n) => n.endsWith(".json")).map((n) => ({ n, m: statSync(join(dir, n)).mtimeMs })).sort((a, b) => b.m - a.m).slice(0, 300);
    for (const f of files) {
      try {
        const r = JSON.parse(readFileSync(join(dir, f.n), "utf8")) as RunResult;
        if (r.collection === collection && r.endpoint === endpoint && r.env === env && r.input !== undefined) return { input: r.input, at: r.at };
      } catch { /* skip unreadable */ }
    }
    return undefined;
  }


  /** The newest run a human made from the page for this endpoint and environment (what a new watch starts from), or undefined. */
  humanLatestRun(collection: string, endpoint: string, env: string): RunResult | undefined {
    const dir = join(this.core.o.workspaceRoot, "runs");
    if (!existsSync(dir)) return undefined;
    const files = readdirSync(dir).filter((n) => n.endsWith(".json")).map((n) => ({ n, m: statSync(join(dir, n)).mtimeMs })).sort((a, b) => b.m - a.m).slice(0, 300);
    for (const f of files) {
      try {
        const r = JSON.parse(readFileSync(join(dir, f.n), "utf8")) as RunResult;
        if (r.actor === "human" && r.collection === collection && r.endpoint === endpoint && r.env === env) return r;
      } catch { /* skip unreadable */ }
    }
    return undefined;
  }
}
