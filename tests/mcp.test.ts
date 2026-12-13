import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, PASSWORD, type Fixture } from "./helpers.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let f: Fixture;
let client: Client;
beforeAll(async () => {
  f = await fixture();
  client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", join(ROOT, "src", "mcp", "index.ts")],
    env: { ...(process.env as Record<string, string>), APISTACK_WORKSPACE: f.ws },
    cwd: ROOT,
  }));
}, 30_000);
afterAll(async () => { await client.close(); await f.close(); });

const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0].text);

describe("MCP server", () => {
  it("request_run rejects a key it does not know instead of dropping it", async () => {
    const r = await client.callTool({ name: "request_run", arguments: { collection: "petstore", endpoint: "pets.create", env: "dev", input: { name: "x" } } }) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/name|unrecognized|unknown/i);
  });

  it("exposes the tools, and none of them can log in, approve or take a credential", async () => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["inbox_list", "inbox_resolve", "search_endpoints", "get_endpoint", "request_run", "get_approval", "get_run_result", "auth_status", "list_variables", "get_guide", "list_payloads", "get_payload", "save_payload", "recent_changes"]));
    for (const n of names) expect(n).not.toMatch(/login|approve|secret|password/);
  });
  it("reads through the server", async () => {
    expect(JSON.parse(text(await client.callTool({ name: "search_endpoints", arguments: { query: "delete pet" } })))[0].id).toBe("pets.delete");
    expect(JSON.parse(text(await client.callTool({ name: "inbox_list", arguments: {} })))).toHaveLength(1);
  });
  it("gets pending_approval for a write and refuses a login endpoint", async () => {
    await f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PASSWORD } });
    const r = JSON.parse(text(await client.callTool({ name: "request_run", arguments: { collection: "petstore", endpoint: "pets.create", env: "dev", input: { body: { name: "x" } } } })));
    expect(r.status).toBe("pending_approval");
    const l = JSON.parse(text(await client.callTool({ name: "request_run", arguments: { collection: "petstore", endpoint: "auth.login", env: "dev" } })));
    expect(l.status).toBe("refused");
  });
  // Last: it saves payloads and runs, which the tests above count.
  it("saves, lists and reads payloads, refuses a credential, and hands out neither secrets nor history", async () => {
    const at = { collection: "petstore", endpoint: "pets.create" };
    const call = async (name: string, args: object) => await client.callTool({ name, arguments: { ...at, ...args } }) as { isError?: boolean; content: { text: string }[] };
    const made = JSON.parse(text(await call("save_payload", { name: "From MCP", request: { body: { name: "Bo" } } })));
    expect(JSON.parse(text(await call("list_payloads", {}))).payloads.map((p: { name: string }) => p.name)).toContain("From MCP");
    expect(JSON.parse(text(await call("get_payload", { id: made.id }))).request.body).toEqual({ name: "Bo" });
    const refused = await call("save_payload", { name: "Leak", request: { body: { password: "hunter2-real" } } });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("credential");
    // what a person saves is kept as written; the client is shown the secret field blanked
    const mine = await f.ui("/api/ui/payload/save", { ...at, name: "Has a secret", request: { body: { name: "S", password: "do-not-show" } } });
    expect(JSON.parse(text(await call("get_payload", { id: mine.json.id }))).request.body.password).toBe("[redacted]");
    // and what only history keeps (a password as typed) comes back through no tool: run records are masked, history is not offered
    await f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PASSWORD } });
    await f.ui("/api/ui/run", { ...at, env: "dev", input: { body: { name: "Bo", password: "only-history-has-this" } } });
    const dir = join(f.ws, "history", "petstore", "pets.create");
    expect(readdirSync(dir).map((n) => readFileSync(join(dir, n), "utf8")).join("")).toContain("only-history-has-this");
    const runs = readdirSync(join(f.ws, "runs"));
    for (const n of runs) expect(readFileSync(join(f.ws, "runs", n), "utf8")).not.toContain("only-history-has-this");
    const seen = [await call("list_payloads", {}), await call("get_payload", { id: made.id }), await call("get_endpoint", { id: "pets.create" }), await client.callTool({ name: "inbox_list", arguments: {} }),
      ...await Promise.all(runs.map((n) => client.callTool({ name: "get_run_result", arguments: { id: n.replace(".json", "") } })))];
    expect(runs.length).toBeGreaterThan(0);
    for (const r of seen) { expect((r as { isError?: boolean }).isError).toBeFalsy(); expect(text(r)).not.toContain("only-history-has-this"); }
    const recent = text(await client.callTool({ name: "recent_changes", arguments: {} }));
    expect(JSON.parse(recent).changes).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "payload", name: "#1 From MCP", by: "agent" }), expect.objectContaining({ kind: "payload", name: "#2 Has a secret", by: "human" })]));
    for (const secret of ["do-not-show", "only-history-has-this", PASSWORD]) expect(recent).not.toContain(secret);
  });
});
