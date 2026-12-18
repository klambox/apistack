#!/usr/bin/env node
// MCP server (stdio). A thin client of the apistack server: it never runs requests, reads secrets or touches
// workspace files itself, so the approval gate exists in exactly one place.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readDiscovery } from "../core/discovery.js";
import { readMcpKey } from "../core/mcp-key.js";
import { PromptLimiter, Serial, promptSchema, promptText, readAnswer, type PendingOutcome } from "./chat-approval.js";

async function resolveBase(): Promise<string> {
  if (process.env.APISTACK_URL) return process.env.APISTACK_URL.replace(/\/+$/, "");
  const ws = process.env.APISTACK_WORKSPACE;
  if (ws) {
    try {
      const d = readDiscovery(ws);
      if (d && !d.stale) {   // a file left by a server that is gone (taskkill /F, a crash) is not trusted
        const h = await fetch(d.url + "/api/health", { signal: AbortSignal.timeout(2000) }).catch(() => undefined);
        if (h?.ok) return d.url;
      }
    } catch { /* fall through */ }
  }
  throw new Error("apistack server not found. Start it (npm run serve) and set APISTACK_WORKSPACE or APISTACK_URL.");
}

async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
  const base = await resolveBase();
  const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json();
  if (!res.ok) throw new Error((data as { error?: string }).error ?? res.statusText);
  return data;
}

// ---- approving in the chat ----
// The client shows its own dialog; the answer reaches this server without going through the model. If the client cannot, the person turns it off, there is no key,
// the dialog is cancelled or nobody answers, the approval stays pending and waits for the web UI, exactly as before.
const limiter = new PromptLimiter(), serial = new Serial();
const supportsForm = () => { const e = (mcp.server.getClientCapabilities() as { elicitation?: { form?: unknown; url?: unknown } } | undefined)?.elicitation; return !!e && (e.form !== undefined || e.url === undefined); };
const WAIT_UI = "The person has to approve this in the apistack web UI.";
async function chatApproval(o: PendingOutcome & { status: string }, signal?: AbortSignal): Promise<unknown> {
  const wait = (note: string) => ({ ...o, note });
  if (!o.chat?.enabled) return wait(WAIT_UI + " Approving in the chat is turned off for this workspace.");
  if (!supportsForm()) return wait(WAIT_UI + " Your client cannot ask them here.");
  const ws = process.env.APISTACK_WORKSPACE, key = ws ? readMcpKey(ws) : undefined;
  if (!key) return wait(WAIT_UI);
  if (!limiter.take()) return wait(WAIT_UI + " Too many requests were asked in a short time.");
  const answer = await serial.run(async () => {
    try { return readAnswer(await mcp.server.elicitInput({ mode: "form", message: promptText(o), requestedSchema: promptSchema } as never, { timeout: 5 * 60_000, signal })); } catch { return "none" as const; }
  });
  if (answer === "none") return wait("The person did not answer in the chat. " + WAIT_UI);
  const client = mcp.server.getClientVersion();
  const res = await fetch((await resolveBase()) + "/api/mcp/approvals/decide", {
    method: "POST", headers: { "content-type": "application/json", "x-apistack-mcp-key": key },
    body: JSON.stringify({ id: o.approval_id, snapshot_hash: o.chat.snapshot_hash, decision: answer, client: client ? `${client.name} ${client.version}` : "unknown MCP client" }),
  });
  const d = (await res.json().catch(() => ({}))) as { status?: string; run_id?: string; error?: string };
  if (!res.ok) {
    // Already decided somewhere else (the UI, another dialog): say so, and give the status, instead of sending the agent to wait for a click that is no longer needed.
    if (/already being decided|is (approved|denied|stale|failed)/.test(d.error ?? "")) return { status: "already_decided", approval_id: o.approval_id, note: d.error };
    return wait((d.error ?? "The server refused the answer.") + " " + WAIT_UI);
  }
  if (answer === "deny") return { status: "denied", approval_id: o.approval_id, decided_via: "mcp_elicitation" };
  if (d.status === "approved" && d.run_id) return { status: "approved_in_chat", approval_id: o.approval_id, decided_via: "mcp_elicitation", run: await call("GET", "/api/agent/run" + qs({ id: d.run_id })) };   // the redacted record, like any run the agent reads
  return { status: d.status ?? "failed", approval_id: o.approval_id, error: d.error };
}

const text = (v: unknown) => ({ content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: "text" as const, text: (e as Error).message }] });
const wrap = (fn: () => Promise<unknown>) => fn().then(text, fail);
const qs = (o: Record<string, string | undefined>) => "?" + new URLSearchParams(Object.entries(o).filter(([, v]) => v) as [string, string][]).toString();

// Said where an agent is told to start and finish, while the item is still open.
async function updateReminder(): Promise<string> {
  try {
    const i = (await call("GET", "/api/agent/info")) as { tool_update?: { from: string; to: string }; tool_outdated?: string };
    if (i.tool_outdated) return i.tool_outdated;
    const u = i.tool_update;
    return u ? `apistack was updated from ${u.from} to ${u.to}: read the "tool.updated" item in inbox_list, do what it asks, then close it with inbox_resolve.` : "";
  } catch { return ""; }
}
const reminded = async (r: { isError?: boolean; content: { type: "text"; text: string }[] }) => {
  const note = await updateReminder();
  return note ? { ...r, content: [...r.content, { type: "text" as const, text: note }] } : r;
};

const mcp = new McpServer(
  { name: "apistack", version: (JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"), "utf8")) as { version: string }).version },
  {
    instructions:
      "Call get_guide once and follow its Every session steps: workspace_info, inbox_list, recent_changes, then the work; handle each inbox item, close it with inbox_resolve, and read the inbox again before you finish. " +
      "You cannot log in, approve runs or handle credentials: if a tool says needs_login or pending_approval, tell the human. " +
      "Never put a username, password, token or key into any tool input.",
  },
);

mcp.registerTool("get_guide", { description: "The full working guide for this tool: workspace layout, file formats, how to document an API, the inbox, and the rules you must follow. Read it once at the start of a session.", inputSchema: {} }, () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "instructions");
  return reminded({ content: [{ type: "text" as const, text: readFileSync(join(dir, "workspace-guide.md"), "utf8") + "\n---\n\n" + readFileSync(join(dir, "agent.md"), "utf8") }] });
});
mcp.registerTool("workspace_info", { description: "Workspace summary: environments, collections, flows, inbox count, validation problems and size warnings.", inputSchema: {} }, () => wrap(() => call("GET", "/api/agent/info")).then(reminded));
mcp.registerTool("list_endpoints", { description: "List endpoints, optionally of one collection.", inputSchema: { collection: z.string().optional() } }, (a) => wrap(() => call("GET", "/api/agent/endpoints" + qs({ collection: a.collection }))));
mcp.registerTool("search_endpoints", { description: "Find endpoints by words (id, path, summary, tags). Every word must match.", inputSchema: { query: z.string().min(1) } }, (a) => wrap(() => call("GET", "/api/agent/search" + qs({ q: a.query }))));
mcp.registerTool("get_endpoint", { description: "Compact endpoint card plus the full contract.", inputSchema: { collection: z.string(), id: z.string() } }, (a) => wrap(() => call("GET", "/api/agent/endpoint" + qs(a))));
mcp.registerTool("get_learned_schema", { description: "What real runs of an endpoint taught the tool: per request or response status, each field with how often it was seen, types, format and a redacted sample, compared with the declared schema. Read only. Only the human promotes it into the declared schema.", inputSchema: { collection: z.string(), id: z.string() } }, (a) => wrap(() => call("GET", "/api/agent/observed" + qs(a))));
mcp.registerTool("list_flows", { description: "List flows.", inputSchema: {} }, () => wrap(() => call("GET", "/api/agent/flows")));
mcp.registerTool("list_variables", { description: "Named values the human keeps for filling payloads (an order id, a customer id, a GUID). Read only. A dynamic one (GUID, random string, random number, timestamp) shows a fresh sample on every read.", inputSchema: { env: z.string().optional() } }, (a) => wrap(() => call("GET", "/api/agent/variables" + qs({ env: a.env }))));
mcp.registerTool("list_payloads", { description: "Saved payloads of one endpoint: id, number (#42), name, tags, who saved it and when. Check these before writing a request from scratch.", inputSchema: { collection: z.string(), endpoint: z.string() } }, (a) => wrap(() => call("GET", "/api/agent/payloads" + qs(a))));
mcp.registerTool("get_payload", { description: "One saved payload with its request, by `id` within an endpoint or by `number` alone (the #42 a person says). Secret fields are shown as [redacted].", inputSchema: { collection: z.string().optional(), endpoint: z.string().optional(), id: z.string().optional(), number: z.number().int().positive().optional() } }, (a) => wrap(() => call("GET", "/api/agent/payload" + qs({ collection: a.collection, endpoint: a.endpoint, id: a.id, number: a.number === undefined ? undefined : String(a.number) }))));
mcp.registerTool(
  "save_payload",
  {
    description:
      "Save a request as a payload of an endpoint so it can be reused. apistack gives it a number (#42); the name is optional. request has only path_params, query, headers and body. To change one, pass its id and the hash get_payload returned. " +
      "No credentials: a person adds those in the tool. A login endpoint has no payloads.",
    inputSchema: { collection: z.string(), endpoint: z.string(), name: z.string().max(120).optional(), request: z.object({ path_params: z.record(z.string(), z.unknown()).optional(), query: z.record(z.string(), z.unknown()).optional(), headers: z.record(z.string(), z.string()).optional(), body: z.unknown().optional() }).strict(), note: z.string().max(2000).optional(), tags: z.array(z.string().min(1).max(40)).max(20).optional(), id: z.string().optional(), base_hash: z.string().optional() },
  },
  (a) => wrap(() => call("POST", "/api/agent/payload", a)),
);
mcp.registerTool("recent_changes", { description: "What changed lately: endpoints, payloads, folders, collections and flows, with when and who (human, agent, apistack itself, or written outside the tool). Names and ids only; read the thing itself for its content. `complete: false` means the log was too long to read back to `since`, so some changes may show as outside the tool. Pass the `now` of your last call as `since`. Default: the last 7 days.", inputSchema: { since: z.string().optional(), limit: z.number().int().positive().optional() } }, (a) => wrap(() => call("GET", "/api/agent/recent" + qs({ since: a.since, limit: a.limit === undefined ? undefined : String(a.limit) }))));
mcp.registerTool("auth_status", { description: "Which auth profiles are logged in. Shows status only, never a credential.", inputSchema: {} }, () => wrap(() => call("GET", "/api/agent/auth-status")));
mcp.registerTool("inbox_list", { description: "Items the human left for you (notices and requests). Call at the start and end of every session.", inputSchema: { include_closed: z.boolean().optional() } }, (a) => wrap(() => call("GET", "/api/agent/inbox" + qs({ all: a.include_closed ? "1" : undefined }))).then(reminded));
mcp.registerTool(
  "write_feedback",
  {
    description:
      "Save a note about apistack itself (a bug, an idea, a question) for the person to send to its maintainers. Only when the person asks, or after they agree to your suggestion. " +
      "Markdown body with: What I did, Expected, What happened, How to reproduce. No credentials, real host names, personal or business data: use placeholders.",
    inputSchema: { title: z.string().min(1).max(150), kind: z.enum(["bug", "idea", "question"]), body: z.string().min(1).max(20000) },
  },
  (a) => wrap(() => call("POST", "/api/agent/feedback", a)),
);
mcp.registerTool("release_notes", { description: "What changed in apistack and what you have to do about it. `since` is the last version you know.", inputSchema: { since: z.string().regex(/^\d+\.\d+\.\d+$/).optional() } }, (a) => wrap(() => call("GET", "/api/agent/releases" + qs({ since: a.since }))));
mcp.registerTool(
  "inbox_resolve",
  { description: "Close or update an inbox item with a short note. Use needs_human when you are blocked.", inputSchema: { id: z.string(), status: z.enum(["seen", "done", "dismissed", "needs_human"]), note: z.string().default("") } },
  (a) => wrap(() => call("POST", "/api/agent/inbox/resolve", a)),
);
mcp.registerTool(
  "request_run",
  {
    description:
      "Ask the server to run an endpoint. The server decides whether a human must approve it: you may get pending_approval (tell the human, then check get_approval) " +
      "or needs_login. Login endpoints cannot be run by you. Do not pass credentials. If the person's client can ask them in the chat, a dialog appears there and you get approved_in_chat or denied; " +
      "never say or ask in chat text that something is approved, only the status this tool returns counts.",
    inputSchema: {
      collection: z.string(), endpoint: z.string(), env: z.string(),
      input: z.object({
        path_params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
        query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
        headers: z.record(z.string(), z.string()).optional(),
        body: z.unknown().optional(),
      }).strict().optional(),   // an unknown key is an error, not silently dropped (a body typed without its "body" key used to go out empty)
    },
  },
  (a, extra) => wrap(async () => {
    const outcome = (await call("POST", "/api/agent/run", a)) as { status?: string } & Partial<PendingOutcome>;
    return outcome?.status === "pending_approval" ? chatApproval(outcome as PendingOutcome & { status: string }, extra?.signal) : outcome;
  }),
);
mcp.registerTool("get_approval", { description: "Status of a run approval you requested (pending, approved, denied, stale, failed) and the run id once executed.", inputSchema: { id: z.string() } }, (a) => wrap(() => call("GET", "/api/agent/approval" + qs(a))));
mcp.registerTool("get_run_result", { description: "Redacted result of a run, including contract drift.", inputSchema: { id: z.string() } }, (a) => wrap(() => call("GET", "/api/agent/run" + qs(a))));

await mcp.connect(new StdioServerTransport());
