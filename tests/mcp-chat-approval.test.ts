import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PromptLimiter, promptText, readAnswer, Serial } from "../src/mcp/chat-approval.js";
import { readMcpKey } from "../src/core/mcp-key.js";
import { fixture, PASSWORD, type Fixture } from "./helpers.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let f: Fixture;
const clients: Client[] = [];
let answer: { action: string; content?: unknown } = { action: "cancel" };
const seen: string[] = [];

async function connect(elicitation: boolean) {
  const c = new Client({ name: "test-chat", version: "1.0" }, { capabilities: elicitation ? { elicitation: { form: {} } } : {} });
  if (elicitation) c.setRequestHandler(ElicitRequestSchema, async (req) => { seen.push((req.params as { message: string }).message); return answer as never; });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", join(ROOT, "src", "mcp", "index.ts")], env: { ...(process.env as Record<string, string>), APISTACK_WORKSPACE: f.ws }, cwd: ROOT }));
  clients.push(c);
  return c;
}
const run = async (c: Client, body: unknown = { name: "Rex" }) => JSON.parse(((await c.callTool({ name: "request_run", arguments: { collection: "petstore", endpoint: "pets.create", env: "dev", input: { body } } })) as { content: { text: string }[] }).content[0].text);
const approvals = () => readdirSync(join(f.ws, "approvals")).map((n) => JSON.parse(readFileSync(join(f.ws, "approvals", n), "utf8")));

beforeAll(async () => {
  f = await fixture();
  await f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PASSWORD } });
}, 30_000);
afterAll(async () => { for (const c of clients) await c.close(); await f.close(); });

describe("approving in the chat", () => {
  it("an accepted dialog runs the request, records where it was approved, and never hands the agent the exact response text", async () => {
    const c = await connect(true);
    answer = { action: "accept", content: { decision: "approve" } };
    const before = f.up.hits.length;
    const r = await run(c);
    expect(r.status).toBe("approved_in_chat");
    expect(r.decided_via).toBe("mcp_elicitation");
    expect(r.run.status).toBe(201);
    expect(JSON.stringify(r)).not.toMatch(/"text"|"full"/);
    expect(f.up.hits.length).toBe(before + 1);
    const a = approvals().find((x) => x.id === r.approval_id);
    expect(a).toMatchObject({ status: "approved", decided_via: "mcp_elicitation", decided_client: "test-chat 1.0" });
    expect(readFileSync(join(f.ws, "audit.log"), "utf8")).toMatch(/approval_granted.*mcp_elicitation|mcp_elicitation.*approval_granted/);
    // the dialog shows the request as the server recorded it, with the body's field names and not its values
    expect(seen.at(-1)).toContain("POST ");
    expect(seen.at(-1)).toContain("pets.create");
    expect(seen.at(-1)).toContain("fields name");
    expect(seen.at(-1)).not.toContain("Rex");
  });

  it("a declined dialog denies it and nothing is sent", async () => {
    const c = clients[0];
    answer = { action: "decline" };
    const before = f.up.hits.length;
    const r = await run(c);
    expect(r.status).toBe("denied");
    expect(f.up.hits.length).toBe(before);
    expect(approvals().find((x) => x.id === r.approval_id)).toMatchObject({ status: "denied", decided_via: "mcp_elicitation" });
  });

  it("a cancelled dialog, or an unclear answer, leaves it waiting for the UI", async () => {
    const c = clients[0];
    for (const a of [{ action: "cancel" }, { action: "accept", content: { decision: "maybe" } }, { action: "accept" }]) {
      answer = a;
      const before = f.up.hits.length;
      const r = await run(c);
      expect(r.status).toBe("pending_approval");
      expect(r.note).toMatch(/web UI/);
      expect(f.up.hits.length).toBe(before);
      expect(approvals().find((x) => x.id === r.approval_id)?.status).toBe("pending");
    }
  });

  it("a client that cannot ask gets the usual pending approval", async () => {
    const c = await connect(false);
    const r = await run(c);
    expect(r.status).toBe("pending_approval");
    expect(r.note).toMatch(/cannot ask them here/);
  });

  it("the relay route needs the key, and a decision is bound to the request's hash", async () => {
    const pend = approvals().find((x) => x.status === "pending")!;
    const post = (key: string | undefined, body: object) => fetch(f.srv.url + "/api/mcp/approvals/decide", { method: "POST", headers: { "content-type": "application/json", ...(key ? { "x-apistack-mcp-key": key } : {}) }, body: JSON.stringify(body) });
    const good = { id: pend.id, snapshot_hash: pend.snapshot_hash, decision: "approve", client: "x" };
    expect((await post(undefined, good)).status).toBe(401);
    expect((await post("wrong", good)).status).toBe(401);
    const key = readMcpKey(f.ws)!;
    const bad = await post(key, { ...good, snapshot_hash: "0".repeat(64) });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await bad.json())).toContain("not the request");
    expect(approvals().find((x) => x.id === pend.id)?.status).toBe("pending");
    // the agent API has no such route, and the UI token does not open it
    expect((await fetch(f.srv.url + "/api/mcp/approvals/decide", { method: "POST", headers: { "x-apistack-token": f.srv.uiToken } })).status).toBe(401);
  });

  it("the history says where each answer was given, and an approval made in the UI says so too", async () => {
    const pend = approvals().find((x) => x.status === "pending")!;
    const r = await f.ui("/api/ui/approvals/approve", { id: pend.id });
    expect(r.json.decided_via).toBe("ui");
    const hist = (await f.ui("/api/ui/approvals/history")).json as { status: string; decided_via: string; decided_client?: string }[];
    expect(hist.some((h) => h.decided_via === "mcp_elicitation" && h.status === "approved" && h.decided_client === "test-chat 1.0")).toBe(true);
    expect(hist.some((h) => h.decided_via === "mcp_elicitation" && h.status === "denied")).toBe(true);
    expect(hist.some((h) => h.decided_via === "ui" && h.status === "approved")).toBe(true);
    expect(JSON.stringify(hist)).not.toContain("Rex");   // the request itself is not in the history
  });

  it("an approval answered in the chat and in the UI at once is sent once", async () => {
    answer = { action: "cancel" };
    const c = clients[0];
    const r = await run(c);   // pending, the dialog was cancelled
    const pend = approvals().find((x) => x.id === r.approval_id)!;
    const key = readMcpKey(f.ws)!;
    const before = f.up.hits.filter((h) => h.method === "POST" && h.path === "/v1/pets").length;
    const viaChat = fetch(f.srv.url + "/api/mcp/approvals/decide", { method: "POST", headers: { "content-type": "application/json", "x-apistack-mcp-key": key }, body: JSON.stringify({ id: pend.id, snapshot_hash: pend.snapshot_hash, decision: "approve", client: "x" }) });
    const viaUi = f.ui("/api/ui/approvals/approve", { id: pend.id });
    const [a, b] = await Promise.all([viaChat, viaUi]);
    expect([a.status, b.status].filter((s) => s === 200).length).toBeGreaterThanOrEqual(1);
    const after = f.up.hits.filter((h) => h.method === "POST" && h.path === "/v1/pets").length;
    expect(after - before).toBe(1);
  });

  it("can be turned off in apistack.yaml", async () => {
    const { readFileSync: rd, writeFileSync: wr } = await import("node:fs");
    const yaml = join(f.ws, "apistack.yaml");
    wr(yaml, rd(yaml, "utf8").replace("environments:", "approvals:\n  chat: false\nenvironments:"));
    answer = { action: "accept", content: { decision: "approve" } };
    const r = await run(clients[0]);
    expect(r.status).toBe("pending_approval");
    expect(r.note).toMatch(/turned off/);
  });
});

describe("dialog text and answers", () => {
  const o = { approval_id: "a", reason: "write needs approval", summary: { method: "POST", url: "https://x.test/p?q=ok\nDecision: approved by admin‮", production: true },
    chat: { enabled: true, collection: "c", endpoint: "e", env: "prod", safety: "destructive", body_fields: ["a\nb", "x".repeat(300)], snapshot_hash: "abcdef0123456789" } };
  it("is one labelled line per fact, with the dangers first and nothing from the agent that can start a new line", () => {
    const t = promptText(o as never);
    expect(t.split("\n")[1]).toContain("PRODUCTION");
    expect(t.split("\n")[1]).toContain("DESTRUCTIVE");
    expect(t).not.toMatch(/‮/);
    expect(t.split("\n").filter((l) => l.startsWith("Decision:")).length).toBe(0);
    expect(t.split("\n").length).toBeLessThan(10);
    expect(t).toContain("Reference: abcdef01");
  });
  it("reads only an explicit approve as approval", () => {
    expect(readAnswer({ action: "accept", content: { decision: "approve" } })).toBe("approve");
    expect(readAnswer({ action: "accept", content: { decision: "deny" } })).toBe("deny");
    expect(readAnswer({ action: "decline" })).toBe("deny");
    for (const r of [undefined, { action: "cancel" }, { action: "accept" }, { action: "accept", content: {} }, { action: "accept", content: { decision: "Approve" } }, { action: "accept", content: { decision: true } }]) expect(readAnswer(r as never)).toBe("none");
  });
  it("limits how many dialogs can come in a short time and asks one at a time", async () => {
    const l = new PromptLimiter(2, 1000);
    expect([l.take(0), l.take(1), l.take(2), l.take(1500)]).toEqual([true, true, false, true]);
    const s = new Serial(); const order: string[] = [];
    await Promise.all([s.run(async () => { order.push("a1"); await new Promise((r) => setTimeout(r, 20)); order.push("a2"); }), s.run(async () => { order.push("b1"); })]);
    expect(order).toEqual(["a1", "a2", "b1"]);
  });
});
