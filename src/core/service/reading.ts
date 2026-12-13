import { recentChanges } from "../recent.js";
import { payloadProblems } from "../payloads.js";
import { search } from "../search.js";
import { endpointCard } from "../card.js";
import { pending as pendingInbox } from "../inbox.js";
import type { Endpoint } from "../types.js";
import { listVariables, valueOf, isDynamic } from "../variables.js";
import type { Core } from "./core.js";

/** Read-only views of the workspace. */
export class Reading {
  constructor(private core: Core) {}

  // ---------- read (agent) ----------
  info() {
    const w = this.core.ws();
    return {
      name: w.meta.name,
      environments: w.meta.environments,
      collections: w.collections.map((c) => ({ name: c.meta.name, title: c.meta.title, description: c.meta.description, endpoints: c.endpoints.length })),
      flows: w.flows.length,
      inbox_waiting: pendingInbox(w.inbox).length,
      problems: [...w.problems, ...payloadProblems(this.core.o.workspaceRoot)],
      warnings: w.warnings,
    };
  }

  agentListEndpoints(collection?: string) {
    return this.core.ws().collections.filter((c) => !collection || c.meta.name === collection).flatMap((c) =>
      c.endpoints.map((e) => ({ collection: c.meta.name, folder: c.folders[e.id] ?? "", id: e.id, method: e.method, path: e.path, summary: e.summary, status: e.status ?? "draft", requires_human: e.requires_human, role: e.role })));
  }

  /** `endpoint` has every schema $ref followed; `raw` is the file as written. */
  getEndpoint(collection: string, id: string): { card: string; endpoint: Endpoint; raw: Endpoint } | undefined {
    const c = this.core.ws().collections.find((x) => x.meta.name === collection);
    const e = c?.endpoints.find((x) => x.id === id);
    return e && c ? { card: endpointCard(collection, e), endpoint: e, raw: c.raw[id] ?? e } : undefined;
  }

  agentSearchEndpoints(q: string) {
    return search(this.core.ws(), q).map((h) => ({ collection: h.collection, id: h.endpoint.id, method: h.endpoint.method, path: h.endpoint.path, summary: h.endpoint.summary }));
  }

  agentRecentChanges(o?: { since?: string; limit?: number }) { return recentChanges(this.core.o.workspaceRoot, o); }
  agentListFlows() { return this.core.ws().flows.map((f) => ({ id: f.id, name: f.name, steps: f.steps.length, status: f.status ?? "draft" })); }

  /** Read only. A dynamic variable has no stored value: the one shown is a fresh sample, and it changes on every read. */
  agentVariables(env: string) {
    return listVariables(this.core.o.workspaceRoot).filter((v) => !env || v.scope === "global" || v.env === env).map((v) => ({ name: v.name, scope: v.scope, env: v.env, kind: v.kind, dynamic: isDynamic(v.kind), value: valueOf(v) }));
  }
}
