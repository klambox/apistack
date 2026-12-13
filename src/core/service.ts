import { Core } from "./service/core.js";
import { UPDATE_TYPE } from "./update-notice.js";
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

/**
 * The single owner of the runner, the approval queue and the secrets.
 * Methods are grouped by who may call them: `agent*` is what an AI client reaches (MCP, CLI),
 * `human*` is only wired to routes that need the UI session token.
 * Each area lives in its own file under service/; this class is the one door to them and builds each exactly once.
 */
export class Service {
  readonly audit: AuditLog;
  private parts;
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
  }

  ws(...a: Parameters<Core["ws"]>): ReturnType<Core["ws"]> { return this.parts.core.ws(...a); }
  info(...a: Parameters<Reading["info"]>): ReturnType<Reading["info"]> { return this.parts.reading.info(...a); }
  listEndpoints(...a: Parameters<Reading["listEndpoints"]>): ReturnType<Reading["listEndpoints"]> { return this.parts.reading.listEndpoints(...a); }
  getEndpoint(...a: Parameters<Reading["getEndpoint"]>): ReturnType<Reading["getEndpoint"]> { return this.parts.reading.getEndpoint(...a); }
  searchEndpoints(...a: Parameters<Reading["searchEndpoints"]>): ReturnType<Reading["searchEndpoints"]> { return this.parts.reading.searchEndpoints(...a); }
  agentVariables(...a: Parameters<Reading["agentVariables"]>): ReturnType<Reading["agentVariables"]> { return this.parts.reading.agentVariables(...a); }
  listFlows(...a: Parameters<Reading["listFlows"]>): ReturnType<Reading["listFlows"]> { return this.parts.reading.listFlows(...a); }
  recentChanges(...a: Parameters<Reading["recentChanges"]>): ReturnType<Reading["recentChanges"]> { return this.parts.reading.recentChanges(...a); }
  inboxList(...a: Parameters<Inbox["inboxList"]>): ReturnType<Inbox["inboxList"]> { return this.parts.inbox.inboxList(...a); }
  inboxDismissAll(...a: Parameters<Inbox["inboxDismissAll"]>): ReturnType<Inbox["inboxDismissAll"]> { return this.parts.inbox.inboxDismissAll(...a); }
  inboxResolve(...a: Parameters<Inbox["inboxResolve"]>): ReturnType<Inbox["inboxResolve"]> { return this.parts.inbox.inboxResolve(...a); }
  authStatus(...a: Parameters<Auth["authStatus"]>): ReturnType<Auth["authStatus"]> { return this.parts.auth.authStatus(...a); }
  agentRequestRun(...a: Parameters<Approvals["agentRequestRun"]>): ReturnType<Approvals["agentRequestRun"]> { return this.parts.approvals.agentRequestRun(...a); }
  decideFromChat(...a: Parameters<Approvals["decideFromChat"]>): ReturnType<Approvals["decideFromChat"]> { return this.parts.approvals.decideFromChat(...a); }
  humanApprove(...a: Parameters<Approvals["humanApprove"]>): ReturnType<Approvals["humanApprove"]> { return this.parts.approvals.humanApprove(...a); }
  humanDeny(...a: Parameters<Approvals["humanDeny"]>): ReturnType<Approvals["humanDeny"]> { return this.parts.approvals.humanDeny(...a); }
  humanDenyAll(...a: Parameters<Approvals["humanDenyAll"]>): ReturnType<Approvals["humanDenyAll"]> { return this.parts.approvals.humanDenyAll(...a); }
  humanRun(...a: Parameters<Runs["humanRun"]>): ReturnType<Runs["humanRun"]> { return this.parts.runs.humanRun(...a); }
  humanFullResponse(...a: Parameters<Runs["humanFullResponse"]>): ReturnType<Runs["humanFullResponse"]> { return this.parts.runs.humanFullResponse(...a); }
  humanRunFile(...a: Parameters<Runs["humanRunFile"]>): ReturnType<Runs["humanRunFile"]> { return this.parts.runs.humanRunFile(...a); }
  getRun(...a: Parameters<Runs["getRun"]>): ReturnType<Runs["getRun"]> { return this.parts.runs.getRun(...a); }
  pruneRuns(...a: Parameters<Runs["pruneRuns"]>): ReturnType<Runs["pruneRuns"]> { return this.parts.runs.pruneRuns(...a); }
  loadApproval(...a: Parameters<Approvals["loadApproval"]>): ReturnType<Approvals["loadApproval"]> { return this.parts.approvals.loadApproval(...a); }
  listApprovals(...a: Parameters<Approvals["listApprovals"]>): ReturnType<Approvals["listApprovals"]> { return this.parts.approvals.listApprovals(...a); }
  approvalHistory(...a: Parameters<Approvals["approvalHistory"]>): ReturnType<Approvals["approvalHistory"]> { return this.parts.approvals.approvalHistory(...a); }
  approvalViews(...a: Parameters<Approvals["approvalViews"]>): ReturnType<Approvals["approvalViews"]> { return this.parts.approvals.approvalViews(...a); }
  humanLogin(...a: Parameters<Auth["humanLogin"]>): ReturnType<Auth["humanLogin"]> { return this.parts.auth.humanLogin(...a); }
  humanSetStaticSecret(...a: Parameters<Auth["humanSetStaticSecret"]>): ReturnType<Auth["humanSetStaticSecret"]> { return this.parts.auth.humanSetStaticSecret(...a); }
  canRevealToken(...a: Parameters<Auth["canRevealToken"]>): ReturnType<Auth["canRevealToken"]> { return this.parts.auth.canRevealToken(...a); }
  humanRevealToken(...a: Parameters<Auth["humanRevealToken"]>): ReturnType<Auth["humanRevealToken"]> { return this.parts.auth.humanRevealToken(...a); }
  humanLogout(...a: Parameters<Auth["humanLogout"]>): ReturnType<Auth["humanLogout"]> { return this.parts.auth.humanLogout(...a); }
  humanCreateFolder(...a: Parameters<DocsEditing["humanCreateFolder"]>): ReturnType<DocsEditing["humanCreateFolder"]> { return this.parts.docs.humanCreateFolder(...a); }
  humanDeleteFolder(...a: Parameters<DocsEditing["humanDeleteFolder"]>): ReturnType<DocsEditing["humanDeleteFolder"]> { return this.parts.docs.humanDeleteFolder(...a); }
  humanMoveEndpoint(...a: Parameters<DocsEditing["humanMoveEndpoint"]>): ReturnType<DocsEditing["humanMoveEndpoint"]> { return this.parts.docs.humanMoveEndpoint(...a); }
  endpointSource(...a: Parameters<DocsEditing["endpointSource"]>): ReturnType<DocsEditing["endpointSource"]> { return this.parts.docs.endpointSource(...a); }
  humanSaveEndpoint(...a: Parameters<DocsEditing["humanSaveEndpoint"]>): ReturnType<DocsEditing["humanSaveEndpoint"]> { return this.parts.docs.humanSaveEndpoint(...a); }
  humanPatchEndpoint(...a: Parameters<DocsEditing["humanPatchEndpoint"]>): ReturnType<DocsEditing["humanPatchEndpoint"]> { return this.parts.docs.humanPatchEndpoint(...a); }
  humanCreateEndpoint(...a: Parameters<DocsEditing["humanCreateEndpoint"]>): ReturnType<DocsEditing["humanCreateEndpoint"]> { return this.parts.docs.humanCreateEndpoint(...a); }
  humanDeleteEndpoint(...a: Parameters<DocsEditing["humanDeleteEndpoint"]>): ReturnType<DocsEditing["humanDeleteEndpoint"]> { return this.parts.docs.humanDeleteEndpoint(...a); }
  humanCreateCollection(...a: Parameters<Collections["humanCreateCollection"]>): ReturnType<Collections["humanCreateCollection"]> { return this.parts.collections.humanCreateCollection(...a); }
  humanUpdateCollection(...a: Parameters<Collections["humanUpdateCollection"]>): ReturnType<Collections["humanUpdateCollection"]> { return this.parts.collections.humanUpdateCollection(...a); }
  humanSaveHistoryKeep(...a: Parameters<Collections["humanSaveHistoryKeep"]>): ReturnType<Collections["humanSaveHistoryKeep"]> { return this.parts.collections.humanSaveHistoryKeep(...a); }
  humanSaveEnvironments(...a: Parameters<Collections["humanSaveEnvironments"]>): ReturnType<Collections["humanSaveEnvironments"]> { return this.parts.collections.humanSaveEnvironments(...a); }
  humanReorderCollections(...a: Parameters<Collections["humanReorderCollections"]>): ReturnType<Collections["humanReorderCollections"]> { return this.parts.collections.humanReorderCollections(...a); }
  uiCollections(...a: Parameters<Collections["uiCollections"]>): ReturnType<Collections["uiCollections"]> { return this.parts.collections.uiCollections(...a); }
  lastRun(...a: Parameters<Runs["lastRun"]>): ReturnType<Runs["lastRun"]> { return this.parts.runs.lastRun(...a); }
  latestHumanRun(...a: Parameters<Runs["latestHumanRun"]>): ReturnType<Runs["latestHumanRun"]> { return this.parts.runs.latestHumanRun(...a); }
  feedbackNotes(...a: Parameters<Feedback["feedbackNotes"]>): ReturnType<Feedback["feedbackNotes"]> { return this.parts.feedback.feedbackNotes(...a); }
  writeFeedback(...a: Parameters<Feedback["writeFeedback"]>): ReturnType<Feedback["writeFeedback"]> { return this.parts.feedback.writeFeedback(...a); }
  humanFeedbackSource(...a: Parameters<Feedback["humanFeedbackSource"]>): ReturnType<Feedback["humanFeedbackSource"]> { return this.parts.feedback.humanFeedbackSource(...a); }
  humanSaveFeedback(...a: Parameters<Feedback["humanSaveFeedback"]>): ReturnType<Feedback["humanSaveFeedback"]> { return this.parts.feedback.humanSaveFeedback(...a); }
  humanDeleteFeedback(...a: Parameters<Feedback["humanDeleteFeedback"]>): ReturnType<Feedback["humanDeleteFeedback"]> { return this.parts.feedback.humanDeleteFeedback(...a); }
  humanPayloads(...a: Parameters<Payloads["humanPayloads"]>): ReturnType<Payloads["humanPayloads"]> { return this.parts.payloads.humanPayloads(...a); }
  humanRenumberPayload(...a: Parameters<Payloads["humanRenumberPayload"]>): ReturnType<Payloads["humanRenumberPayload"]> { return this.parts.payloads.humanRenumberPayload(...a); }
  humanPayloadMarks(...a: Parameters<Payloads["humanPayloadMarks"]>): ReturnType<Payloads["humanPayloadMarks"]> { return this.parts.payloads.humanPayloadMarks(...a); }
  humanMatchPayload(...a: Parameters<Payloads["humanMatchPayload"]>): ReturnType<Payloads["humanMatchPayload"]> { return this.parts.payloads.humanMatchPayload(...a); }
  humanSetExample(...a: Parameters<Payloads["humanSetExample"]>): ReturnType<Payloads["humanSetExample"]> { return this.parts.payloads.humanSetExample(...a); }
  humanMoveExamples(...a: Parameters<Payloads["humanMoveExamples"]>): ReturnType<Payloads["humanMoveExamples"]> { return this.parts.payloads.humanMoveExamples(...a); }
  exampleRequest(...a: Parameters<Payloads["exampleRequest"]>): ReturnType<Payloads["exampleRequest"]> { return this.parts.payloads.exampleRequest(...a); }
  humanHistoryResponse(...a: Parameters<Payloads["humanHistoryResponse"]>): ReturnType<Payloads["humanHistoryResponse"]> { return this.parts.payloads.humanHistoryResponse(...a); }
  humanDeleteHistory(...a: Parameters<Payloads["humanDeleteHistory"]>): ReturnType<Payloads["humanDeleteHistory"]> { return this.parts.payloads.humanDeleteHistory(...a); }
  humanPayloadScope(...a: Parameters<Payloads["humanPayloadScope"]>): ReturnType<Payloads["humanPayloadScope"]> { return this.parts.payloads.humanPayloadScope(...a); }
  humanPayloadIndex(): ReturnType<Payloads["humanPayloadIndex"]> { return this.parts.payloads.humanPayloadIndex(); }
  agentListPayloads(...a: Parameters<Payloads["agentListPayloads"]>): ReturnType<Payloads["agentListPayloads"]> { return this.parts.payloads.agentListPayloads(...a); }
  agentGetPayload(...a: Parameters<Payloads["agentGetPayload"]>): ReturnType<Payloads["agentGetPayload"]> { return this.parts.payloads.agentGetPayload(...a); }
  humanSavePayload(...a: Parameters<Payloads["humanSavePayload"]>): ReturnType<Payloads["humanSavePayload"]> { return this.parts.payloads.humanSavePayload(...a); }
  agentSavePayload(...a: Parameters<Payloads["agentSavePayload"]>): ReturnType<Payloads["agentSavePayload"]> { return this.parts.payloads.agentSavePayload(...a); }
  humanDeletePayload(...a: Parameters<Payloads["humanDeletePayload"]>): ReturnType<Payloads["humanDeletePayload"]> { return this.parts.payloads.humanDeletePayload(...a); }
  // Answers put together from more than one area.
  /** The workspace summary, with the pending "tool updated" notice so an agent cannot miss it. */
  agentInfo() {
    const i = this.info();
    const u = this.inboxList().find((x) => x.type === UPDATE_TYPE)?.payload as { from?: string; to?: string } | undefined;
    return { ...i, inbox: i.inbox_waiting, ...(u ? { tool_update: { from: u.from, to: u.to } } : {}) };
  }
  /** An example kept as a payload stands in for the ones written in the file. */
  agentEndpoint(collection: string, id: string) {
    const e = this.getEndpoint(collection, id);
    if (!e) return undefined;
    const ex = this.exampleRequest(collection, id, true);
    return { card: e.card, endpoint: ex ? { ...e.endpoint, examples: [ex.request] } : e.endpoint };
  }
  uiEndpoint(collection: string, id: string) {
    const e = this.getEndpoint(collection, id);
    if (!e) return undefined;
    const ex = this.exampleRequest(collection, id, false);
    const endpoint = ex ? { ...e.endpoint, examples: [ex.request] } : e.endpoint;   // `raw` stays what the file says
    return { endpoint, ...(e.raw === endpoint ? {} : { raw: e.raw }), ...(ex ? { example_payload: { id: ex.id, name: ex.name } } : {}), ...this.endpointSource(collection, id) };
  }
  knows(...a: Parameters<Learning["knows"]>): ReturnType<Learning["knows"]> { return this.parts.learning.knows(...a); }
  validatePart(...a: Parameters<Learning["validatePart"]>): ReturnType<Learning["validatePart"]> { return this.parts.learning.validatePart(...a); }
  readObserved(...a: Parameters<Learning["readObserved"]>): ReturnType<Learning["readObserved"]> { return this.parts.learning.readObserved(...a); }
  observedView(...a: Parameters<Learning["observedView"]>): ReturnType<Learning["observedView"]> { return this.parts.learning.observedView(...a); }
  humanPromote(...a: Parameters<Learning["humanPromote"]>): ReturnType<Learning["humanPromote"]> { return this.parts.learning.humanPromote(...a); }
}
