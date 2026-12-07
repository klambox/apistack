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
    expect(names).toEqual(expect.arrayContaining(["inbox_list", "inbox_resolve", "search_endpoints", "get_endpoint", "request_run", "get_approval", "get_run_result", "auth_status", "list_variables", "get_guide"]));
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
});
