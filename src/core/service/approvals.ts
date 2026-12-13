import { inputKeyProblem } from "../payload.js";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { decide } from "../gate.js";
import { containsCredential, redactText, redactValue } from "../redact.js";
import { resolveRequest, secretFormFields, snapshotHash, type ResolvedRequest, type RunInput } from "../runner.js";
import { writeAtomic } from "../atomic.js";
import { Approval, AgentRunOutcome, DecidedHow, SAFE_ID, maskFormBody, safeJson } from "./shared.js";
import type { Core } from "./core.js";
import type { Runs } from "./runs.js";

/** The gate: an agent asks, a person decides. This object owns the set of approvals being decided, so one cannot be sent twice. */
export class Approvals {
  constructor(private core: Core, private runs: Runs) {}

  // ---------- run ----------
  /** The agent's only way to run something. The gate decides; the agent cannot skip it. */
  async agentRequestRun(run: RunInput): Promise<AgentRunOutcome> {
    if (containsCredential(run.input ?? {})) {
      this.core.audit.write({ type: "run_refused", actor: "agent", reason: "input_looks_like_credential", collection: run.collection, endpoint: run.endpoint });
      return { status: "refused", reason: "Input looks like it contains a credential. Credentials are entered by the human on the Auth page." };
    }
    const ctx = this.core.context(run);
    if (ctx.error !== undefined) return { status: "refused", reason: ctx.error };
    const { w, ep, env, collection } = ctx;
    const shape = inputKeyProblem(ep, run.input);
    if (shape) return { status: "refused", reason: shape };
    // A field the schema marks format: password may have any name, so the name-based check above cannot see it.
    const sent = run.input?.body as Record<string, unknown> | undefined;
    if (sent && typeof sent === "object" && secretFormFields(ep).some((n) => sent[n] !== undefined && sent[n] !== null && sent[n] !== "")) {
      return { status: "refused", reason: "A field of this body is a secret (format: password). Secrets are entered by the human, not sent by an agent." };
    }
    const decision = decide(ep, env);
    if (!decision.allowed) {
      this.core.audit.write({ type: "run_refused", actor: "agent", reason: decision.reason, collection: run.collection, endpoint: run.endpoint, env: run.env });
      return { status: "refused", reason: decision.reason };
    }
    let req: ResolvedRequest;
    try { req = resolveRequest(collection.meta, ep, env, run.input); } catch (e) { return { status: "refused", reason: (e as Error).message }; }
    const missing = await this.core.missingLogin(w, run.collection, req.profile, run.env);
    if (missing) return missing;
    if (decision.needsApproval) {
      const approval: Approval = {
        id: randomUUID().slice(0, 8), created_at: new Date().toISOString(), status: "pending",
        collection: run.collection, endpoint: run.endpoint, env: run.env, input: run.input ?? {},
        snapshot_hash: snapshotHash(run.collection, ep, run.env, req),
        summary: { method: req.method, url: redactText(req.url), production: env.production === true, reason: decision.reason },
      };
      this.saveApproval(approval);
      this.core.audit.write({ type: "approval_requested", actor: "agent", approval_id: approval.id, collection: run.collection, endpoint: run.endpoint, env: run.env });
      const bodyFields = req.form ? req.form.fields.map(([k]) => k) : req.body !== undefined && req.body !== null && typeof safeJson(req.body) === "object" && !Array.isArray(safeJson(req.body)) ? Object.keys(safeJson(req.body) as object) : [];
      return { status: "pending_approval", approval_id: approval.id, reason: decision.reason, summary: approval.summary,
        chat: { enabled: w.meta.approvals?.chat !== false, collection: run.collection, endpoint: run.endpoint, env: run.env, safety: ep.safety ?? "unknown", body_fields: bodyFields.slice(0, 30), snapshot_hash: approval.snapshot_hash } };
    }
    const result = await this.runs.execute(w, run, ep, req, "agent");
    return { status: "done", run: result };
  }


  /**
   * The person answered in their MCP client's own dialog (elicitation). The MCP server relays only the answer, bound to the exact request by its hash.
   * Returns the approval record and nothing of the run: the exact response text is for the person, and the agent reads the redacted result the usual way.
   */
  async decideFromChat(id: string, snapshotHash: string, decision: "approve" | "deny", client: string): Promise<Approval> {
    if (this.core.ws().meta.approvals?.chat === false) throw new Error("Approving in the chat is turned off for this workspace (approvals.chat in apistack.yaml). Use the web UI.");
    const a = this.agentGetApproval(id);
    if (a.status !== "pending") throw new Error(`Approval ${id} is ${a.status}`);
    if (a.snapshot_hash !== snapshotHash) throw new Error("That is not the request the approval was made for.");
    const how: DecidedHow = { via: "mcp_elicitation", client: client.slice(0, 80) };
    return decision === "approve" ? this.humanApprove(id, how) : this.humanDeny(id, how);
  }


  /** Human approves a pending request. Runs it only if what was approved still matches the contract on disk. */
  /** Approvals being decided right now. The UI and the chat can both answer the same one; without this both could pass the "still pending" check and send the request twice. */
  private deciding = new Set<string>();

  private claim(id: string) {
    if (this.deciding.has(id)) throw new Error(`Approval ${id} is already being decided (in another place). Look at its status.`);
    this.deciding.add(id);
    return () => { this.deciding.delete(id); };
  }


  async humanApprove(id: string, how: DecidedHow = { via: "ui" }): Promise<Approval> {
    const release = this.claim(id);
    try { return await this.approveClaimed(id, how); } finally { release(); }
  }


  private async approveClaimed(id: string, how: DecidedHow): Promise<Approval> {
    const a = this.agentGetApproval(id);
    a.decided_via = how.via; if (how.client) a.decided_client = how.client;
    if (a.status !== "pending") throw new Error(`Approval ${id} is ${a.status}`);
    const ctx = this.core.context({ collection: a.collection, endpoint: a.endpoint, env: a.env });
    if (ctx.error !== undefined) return this.finishApproval(a, "failed", ctx.error);
    const { w, ep, env, collection } = ctx;
    let req: ResolvedRequest;
    try { req = resolveRequest(collection.meta, ep, env, a.input); } catch (e) { return this.finishApproval(a, "failed", (e as Error).message); }
    if (snapshotHash(a.collection, ep, a.env, req) !== a.snapshot_hash) {
      this.core.audit.write({ type: "approval_stale", actor: "system", approval_id: id });
      return this.finishApproval(a, "stale", "The endpoint or the request changed after it was requested. Ask the agent to request it again.");
    }
    const missing = await this.core.missingLogin(w, a.collection, req.profile, a.env);
    if (missing) return this.finishApproval(a, "failed", missing.message);
    this.core.audit.write({ type: "approval_granted", actor: "human", via: how.via, ...(how.client ? { client: how.client } : {}), approval_id: id, collection: a.collection, endpoint: a.endpoint, env: a.env });
    try {
      const result = await this.runs.execute(w, { collection: a.collection, endpoint: a.endpoint, env: a.env, input: a.input }, ep, req, "human", id);
      a.run_id = result.id;
      return this.finishApproval(a, "approved");
    } catch (e) {
      return this.finishApproval(a, "failed", redactText((e as Error).message));
    }
  }


  humanDeny(id: string, how: DecidedHow = { via: "ui" }): Approval {
    const release = this.claim(id);
    try { return this.denyClaimed(id, how); } finally { release(); }
  }


  /**
   * Denies the listed pending requests, the ones the person was shown. One that is being answered elsewhere, or already was, is skipped
   * and counted; it never stops the rest.
   */
  humanDenyAll(ids: string[]): { denied: number; skipped: number } {
    let denied = 0, skipped = 0;
    for (const id of new Set(ids)) {
      try { this.humanDeny(id); denied++; } catch { skipped++; }
    }
    this.core.audit.write({ type: "approvals_denied_all", actor: "human", via: "ui", count: denied, skipped });
    return { denied, skipped };
  }


  private denyClaimed(id: string, how: DecidedHow): Approval {
    const a = this.agentGetApproval(id);
    if (a.status !== "pending") throw new Error(`Approval ${id} is ${a.status}`);
    a.decided_via = how.via; if (how.client) a.decided_client = how.client;
    this.core.audit.write({ type: "approval_denied", actor: "human", via: how.via, ...(how.client ? { client: how.client } : {}), approval_id: id });
    return this.finishApproval(a, "denied");
  }


  // ---------- approvals ----------
  private saveApproval(a: Approval) { writeAtomic(join(this.core.dir("approvals"), `${a.id}.json`), JSON.stringify({ schema_version: 1, ...a }, null, 2), "utf8"); }

  private finishApproval(a: Approval, status: Approval["status"], error?: string): Approval {
    a.status = status; a.decided_at = new Date().toISOString(); if (error) a.error = error;
    this.saveApproval(a);
    return a;
  }

  agentGetApproval(id: string): Approval {
    if (!SAFE_ID.test(id)) throw new Error("Invalid approval id");
    const f = join(this.core.o.workspaceRoot, "approvals", `${id}.json`);
    if (!existsSync(f)) throw new Error(`No approval ${id}`);
    return JSON.parse(readFileSync(f, "utf8")) as Approval;
  }

  /**
   * `recentDays`: the page polls this every few seconds, so by default it only reads files touched in the last week (a stat per file, no parse for
   * the rest). Older ones are not deleted and still load by id and in the full list the human opens on purpose (recentDays omitted).
   */
  listApprovals(status?: Approval["status"], recentDays?: number): Approval[] {
    const d = join(this.core.o.workspaceRoot, "approvals");
    if (!existsSync(d)) return [];
    const since = recentDays ? Date.now() - recentDays * 86_400_000 : 0;
    return readdirSync(d).filter((n) => n.endsWith(".json")).filter((n) => !since || statSync(join(d, n)).mtimeMs >= since)
      .flatMap((n) => { try { return [JSON.parse(readFileSync(join(d, n), "utf8")) as Approval]; } catch { return []; } })   // one damaged file must not hide the rest
      .filter((a) => typeof a?.created_at === "string" && (!status || a.status === status)).sort((a, b) => a.created_at.localeCompare(b.created_at));
  }


  /**
   * What the human is shown. Re-resolved from the stored input and the endpoint as it is now, never from the
   * stored summary: the approvals folder is writable by the agent, so its text cannot be trusted as the display.
   */
  /**
   * Decided approvals of the last days, for the history list: which endpoint, how it ended and where the answer was given. Only fields that say
   * who decided and when; the request itself is not shown here (that is what the pending list re-resolves), because these files are agent-writable.
   */
  humanApprovalHistory(days = 7) {
    return this.listApprovals(undefined, days).filter((a) => a.status !== "pending")
      .map((a) => ({ id: a.id, status: a.status, collection: a.collection, endpoint: a.endpoint, env: a.env, created_at: a.created_at, decided_at: a.decided_at, decided_via: a.decided_via ?? "ui", decided_client: a.decided_client }))
      .sort((x, y) => (y.decided_at ?? y.created_at).localeCompare(x.decided_at ?? x.created_at)).slice(0, 50);
  }


  async humanApprovalViews(status?: Approval["status"], recentDays?: number) {
    const out = [];
    for (const a of this.listApprovals(status, recentDays)) {
      const ctx = this.core.context(a);
      const base = { id: a.id, status: a.status, collection: a.collection, endpoint: a.endpoint, env: a.env, created_at: a.created_at, decided_at: a.decided_at, decided_via: a.decided_via ?? (a.decided_at ? "ui" : undefined), decided_client: a.decided_client };
      if (ctx.error !== undefined) { out.push({ ...base, error: ctx.error }); continue; }
      try {
        const req = resolveRequest(ctx.collection.meta, ctx.ep, ctx.env, a.input);
        const secrets = await this.core.knownSecrets(ctx.w, a.collection);
        const stale = snapshotHash(a.collection, ctx.ep, a.env, req) !== a.snapshot_hash;
        const d = decide(ctx.ep, ctx.env);
        out.push({
          ...base, method: req.method, url: redactText(req.url, secrets), production: ctx.env.production === true,
          safety: ctx.ep.safety ?? "unknown", reason: d.reason, stale,
          headers: redactValue(req.headers, secrets),
          body: req.form ? maskFormBody(redactValue(Object.fromEntries(req.form.fields), secrets), ctx.ep) : req.body === undefined ? undefined : redactValue(safeJson(req.body), secrets),
        });
      } catch (e) { out.push({ ...base, error: (e as Error).message }); }
    }
    return out;
  }
}
