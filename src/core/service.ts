import { Core } from "./service/core.js";
import { olderThanWorkspace, UPDATE_TYPE } from "./update-notice.js";
import { Reading } from "./service/reading.js";
import { Inbox } from "./service/inbox.js";
import { Learning } from "./service/learning.js";
import { Runs } from "./service/runs.js";
import { Approvals } from "./service/approvals.js";
import { Auth } from "./service/auth.js";
import { DocsEditing } from "./service/docs.js";
import { Collections } from "./service/collections.js";
import { Feedback } from "./service/feedback.js";
import { Payloads } from "./service/payloads.js";
import type { AuditLog } from "./audit.js";
import type { ServiceOptions } from "./service/shared.js";

export type { Approval, ChatApprovalInfo, AgentRunOutcome, DecidedHow, ServiceOptions, LoginResult, FieldRow } from "./service/shared.js";
export { jwtExpiry } from "./service/shared.js";

type Parts = { core: Core; reading: Reading; inbox: Inbox; learning: Learning; runs: Runs; approvals: Approvals; auth: Auth; docs: DocsEditing; collections: Collections; feedback: Feedback; payloads: Payloads };

/** What the server may call, by the area that does it. A method that is not listed here cannot be reached from outside service/. */
const SURFACE = {
  core: ["ws"],
  reading: ["agentListEndpoints", "agentSearchEndpoints", "agentVariables", "agentListFlows", "agentRecentChanges"],
  inbox: ["agentInboxList", "humanDismissAllInbox", "inboxResolve"],
  learning: ["humanKnows", "humanValidatePart", "observedView", "humanPromote"],
  runs: ["humanRun", "humanFullResponse", "humanRunFile", "agentGetRun", "humanLastRun", "humanLatestRun", "pruneRuns"],
  approvals: ["agentRequestRun", "decideFromChat", "humanApprove", "humanDeny", "humanDenyAll", "agentGetApproval", "humanApprovalHistory", "humanApprovalViews"],
  auth: ["authStatus", "humanLogin", "humanSetStaticSecret", "humanCanRevealToken", "humanRevealToken", "humanLogout"],
  docs: ["humanCreateFolder", "humanDeleteFolder", "humanMoveEndpoint", "humanSaveEndpoint", "humanPatchEndpoint", "humanCreateEndpoint", "humanDeleteEndpoint"],
  collections: ["humanCreateCollection", "humanUpdateCollection", "humanSaveHistoryKeep", "humanSaveEnvironments", "humanReorderCollections", "humanCollections"],
  feedback: ["humanFeedbackNotes", "agentWriteFeedback", "humanFeedbackSource", "humanSaveFeedback", "humanDeleteFeedback"],
  payloads: ["humanPayloads", "humanRenumberPayload", "humanPayloadMarks", "humanMatchPayload", "humanSetExample", "humanMoveExamples", "humanHistoryResponse", "humanDeleteHistory", "humanPayloadScope", "humanPayloadIndex", "agentListPayloads", "agentGetPayload", "humanSavePayload", "agentSavePayload", "humanDeletePayload"],
} as const satisfies { [A in keyof Parts]: readonly (keyof Parts[A])[] };

type Intersect<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;
type Surface = Intersect<{ [A in keyof Parts]: Pick<Parts[A], Extract<(typeof SURFACE)[A][number], keyof Parts[A]>> }[keyof Parts]>;
export interface Service extends Surface {}

/**
 * The single owner of the runner, the approval queue and the secrets.
 * The name says who may call a method: `agent*` is what an AI client reaches (MCP, CLI), so it returns nothing only a person may see
 * (the page reads some of those routes too). `human*` is only wired to routes that need the UI session token. One with neither
 * prefix is shared by both, or internal (`decideFromChat` answers to the MCP server's own key).
 * Each area lives in its own file under service/; this class is the one door to them and builds each exactly once.
 */
export class Service {
  readonly audit: AuditLog;
  private parts: Parts;
  constructor(o: ServiceOptions) {
    const core = new Core(o);
    const reading = new Reading(core);
    const inbox = new Inbox(core);
    const learning = new Learning(core);
    const runs = new Runs(core, learning);
    const approvals = new Approvals(core, runs);
    const auth = new Auth(core);
    const docs = new DocsEditing(core);
    const collections = new Collections(core, auth);
    const feedback = new Feedback(core);
    const payloads = new Payloads(core, docs);
    this.audit = core.audit;
    this.parts = { core, reading, inbox, learning, runs, approvals, auth, docs, collections, feedback, payloads };
    for (const [area, names] of Object.entries(SURFACE)) {
      const part = this.parts[area as keyof Parts] as unknown as Record<string, (...a: unknown[]) => unknown>;
      for (const name of names) (this as unknown as Record<string, unknown>)[name] = part[name].bind(part);
    }
  }

  // Answers put together from more than one area.
  /** The workspace summary, with the pending "tool updated" notice so an agent cannot miss it. */
  agentInfo() {
    const i = this.parts.reading.info();
    const u = this.agentInboxList().find((x) => x.type === UPDATE_TYPE)?.payload as { from?: string; to?: string } | undefined;
    const outdated = olderThanWorkspace(this.parts.core.o.workspaceRoot);
    return { ...i, inbox: i.inbox_waiting, ...(u ? { tool_update: { from: u.from, to: u.to } } : {}), ...(outdated ? { tool_outdated: outdated } : {}) };
  }
  /** An example kept as a payload stands in for the ones written in the file. */
  agentEndpoint(collection: string, id: string) {
    const e = this.parts.reading.getEndpoint(collection, id);
    if (!e) return undefined;
    const ex = this.parts.payloads.exampleRequest(collection, id, true);
    return { card: e.card, endpoint: ex ? { ...e.endpoint, examples: [ex.request] } : e.endpoint };
  }
  humanEndpoint(collection: string, id: string) {
    const e = this.parts.reading.getEndpoint(collection, id);
    if (!e) return undefined;
    const ex = this.parts.payloads.exampleRequest(collection, id, false);
    const endpoint = ex ? { ...e.endpoint, examples: [ex.request] } : e.endpoint;   // `raw` stays what the file says
    return { endpoint, ...(e.raw === endpoint ? {} : { raw: e.raw }), ...(ex ? { example_payload: { id: ex.id, name: ex.name } } : {}), ...this.parts.docs.endpointSource(collection, id) };
  }
}
