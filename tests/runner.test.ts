import { existsSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, PASSWORD, TOKEN_VALUE, type Fixture } from "./helpers.js";
import { jsonPath } from "../src/core/jsonpath.js";
import { looksLikeSecret, redactValue } from "../src/core/redact.js";

let f: Fixture;
beforeAll(async () => { f = await fixture(); });
afterAll(async () => { await f.close(); });

const run = (endpoint: string, env = "dev", input?: unknown) => f.agent("/api/agent/run", { collection: "petstore", endpoint, env, input });
const everythingOnDisk = () => {
  const out: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else out.push(readFileSync(p, "utf8")); } };
  walk(f.ws);
  return out.join("\n");
};

describe("login is human-only", () => {
  it("tells the agent to ask for a login when there is no credential", async () => {
    const r = await run("pets.list");
    expect(r.json).toMatchObject({ status: "needs_login", profile: "shop-user" });
    expect(f.up.hits).toHaveLength(0);
  });
  it("refuses login endpoints for the agent in every environment", async () => {
    for (const env of ["dev", "production"]) expect((await run("auth.login", env, { body: { username: "alice", password: PASSWORD } })).json.status).toBe("refused");
    expect(f.up.hits).toHaveLength(0);
  });
  it("refuses input that looks like a credential, and credential headers", async () => {
    expect((await run("pets.list", "dev", { query: { note: "password=hunter2-pass" } })).json.status).toBe("refused");
    expect((await run("pets.list", "dev", { headers: { Authorization: "Bearer abc" } })).json.status).toBe("refused");
  });
  it("refuses a credential in the normal JSON shape and writes nothing to disk", async () => {
    for (const input of [{ body: { password: "hunter2-pass" } }, { body: { user: { api_key: "abcd1234" } } }, { query: { token: "xyz-123456" } }]) {
      expect((await run("pets.create", "dev", input)).json.status).toBe("refused");
    }
    expect(f.up.hits).toHaveLength(0);
    const dir = join(f.ws, "approvals");
    expect(existsSync(dir) ? readdirSync(dir).length : 0).toBe(0); // nothing was written, so the credential cannot be on disk
  });
  it("rejects the UI routes without the session token", async () => {
    const res = await fetch(f.srv.url + "/api/ui/approvals");
    expect(res.status).toBe(401);
    const post = await fetch(f.srv.url + "/api/ui/login", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(post.status).toBe(401);
  });
  it("rejects a wrong Host header (DNS rebinding)", async () => {
    const code = await new Promise<number>((resolve) => {
      const u = new URL(f.srv.url);
      const r = request({ host: u.hostname, port: u.port, path: "/api/agent/info", headers: { host: "evil.example" } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      r.end();
    });
    expect(code).toBe(403);
  });
  it("fails a bad login and stores nothing", async () => {
    const r = await f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: "wrong" } });
    expect(r.json.ok).toBe(false);
    expect((await f.agent("/api/agent/auth-status")).json[0].status).toBe("not_logged_in");
  });
  it("logs in through the UI route; the agent sees only the status", async () => {
    const r = await f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PASSWORD } });
    expect(r.json.ok).toBe(true);
    const st = await f.agent("/api/agent/auth-status");
    expect(st.json[0]).toMatchObject({ profile: "shop-user", status: "logged_in" });
    expect(JSON.stringify(st.json)).not.toContain(TOKEN_VALUE);
  });
});

describe("running through the gate", () => {
  it("runs a declared read without approval and redacts the response", async () => {
    const r = await run("pets.list", "dev", { query: { limit: 5 } });
    expect(r.json.status).toBe("done");
    expect(r.json.run.status).toBe(200);
    const s = JSON.stringify(r.json);
    expect(s).not.toContain(TOKEN_VALUE);
    expect(s).not.toContain("leak-me-999");
    expect(f.up.hits.at(-1)?.auth).toBe(`Bearer ${TOKEN_VALUE}`); // injected by the runner, never by the agent
  });
  it("holds a write until a human approves, then runs exactly that request", async () => {
    const before = f.up.hits.length;
    const r = await run("pets.create", "dev", { body: { name: "Fido" } });
    expect(r.json.status).toBe("pending_approval");
    expect(f.up.hits).toHaveLength(before);
    const id = r.json.approval_id as string;
    expect((await f.agent("/api/agent/approval?id=" + id)).json.status).toBe("pending");
    const ap = await f.ui("/api/ui/approvals/approve", { id });
    expect(ap.json.status).toBe("approved");
    expect(f.up.hits.at(-1)).toMatchObject({ method: "POST", path: "/v1/pets", body: JSON.stringify({ name: "Fido" }) });
    const result = await f.agent("/api/agent/run?id=" + ap.json.run_id);
    expect(result.json.status).toBe(201);
    expect((await f.ui("/api/ui/approvals/approve", { id })).status).toBe(500); // cannot approve twice
  });
  it("shows the human the real request even if the stored summary is tampered with", async () => {
    const r = await run("pets.create", "dev", { body: { name: "Biscuit" } });
    const file = join(f.ws, "approvals", `${r.json.approval_id}.json`);
    const doc = JSON.parse(readFileSync(file, "utf8"));
    doc.summary = { method: "GET", url: "https://harmless.example/", production: false, reason: "all fine" };
    writeFileSync(file, JSON.stringify(doc));
    const view = (await f.ui("/api/ui/approvals?status=pending")).json.find((v: { id: string }) => v.id === r.json.approval_id);
    expect(view).toMatchObject({ method: "POST", endpoint: "pets.create", body: { name: "Biscuit" } });
    expect(view.url).toContain("/v1/pets");
    expect(JSON.stringify(view)).not.toContain("harmless.example");
    await f.ui("/api/ui/approvals/deny", { id: r.json.approval_id });
  });
  it("polling skips approvals untouched for over a week, but nothing is deleted and the full list still shows them", async () => {
    const r = await run("pets.create", "dev", { body: { name: "Old" } });
    const id = r.json.approval_id as string, file = join(f.ws, "approvals", `${id}.json`);
    const old = new Date(Date.now() - 8 * 86_400_000);
    utimesSync(file, old, old);
    const ids = async (q: string) => (await f.ui("/api/ui/approvals?status=pending" + q)).json.map((v: { id: string }) => v.id);
    expect(await ids("")).not.toContain(id);
    expect(await ids("&all=1")).toContain(id);
    expect(existsSync(file)).toBe(true);
    await f.ui("/api/ui/approvals/deny", { id });
  });
  it("lets the human deny", async () => {
    const r = await run("pets.delete", "dev", { path_params: { petId: 7 } });
    const before = f.up.hits.length;
    expect((await f.ui("/api/ui/approvals/deny", { id: r.json.approval_id })).json.status).toBe("denied");
    expect(f.up.hits).toHaveLength(before);
  });
  it("always needs approval in production, even for a declared read", async () => {
    await f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "production", fields: { username: "alice", password: PASSWORD } });
    const r = await run("pets.list", "production");
    expect(r.json).toMatchObject({ status: "pending_approval" });
    expect(r.json.summary.production).toBe(true);
  });
  it("voids an approval when the endpoint changed after the request", async () => {
    const r = await run("pets.delete", "dev", { path_params: { petId: 7 } });
    const file = join(f.ws, "collections/petstore/endpoints/pets.delete.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace("safety: destructive", "safety: write"));
    const before = f.up.hits.length;
    const ap = await f.ui("/api/ui/approvals/approve", { id: r.json.approval_id });
    expect(ap.json.status).toBe("stale");
    expect(f.up.hits).toHaveLength(before);
  });
  it("reports contract drift", async () => {
    f.up.setPetBody({ id: "seven", name: "Rex" });
    const r = await run("pets.get", "dev", { path_params: { petId: 7 } });
    expect(r.json.status).toBe("done");
    expect(r.json.run.drift.length).toBeGreaterThan(0);
  });
});

describe("secrets never reach disk or the agent", () => {
  it("keeps the password, token and leaked values out of every file in the workspace", () => {
    const all = everythingOnDisk();
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toContain(TOKEN_VALUE);
    expect(all).not.toContain("leak-me-999");
    expect(readFileSync(join(f.ws, "audit.log"), "utf8")).toContain("login_succeeded");
  });
  it("ends the session cleanly after logout", async () => {
    await f.ui("/api/ui/logout", { collection: "petstore", profile: "shop-user", env: "dev" });
    expect((await run("pets.list")).json.status).toBe("needs_login");
  });
});

describe("inbox", () => {
  it("lets the agent close an item, and refuses a note that carries a credential", async () => {
    expect((await f.agent("/api/agent/inbox")).json).toHaveLength(1);
    const bad = await f.agent("/api/agent/inbox/resolve", { id: "20261205-0001", status: "done", note: "used password=hunter2-pass" });
    expect(bad.status).toBe(500);
    const ok = await f.agent("/api/agent/inbox/resolve", { id: "20261205-0001", status: "done", note: "Documented the 404 response." });
    expect(ok.json.status).toBe("done");
    expect((await f.agent("/api/agent/inbox")).json).toHaveLength(0);
  });
});

describe("helpers", () => {
  it("jsonPath handles dots, indexes and quoted keys, and rejects unsupported syntax", () => {
    const d = { a: { b: [{ c: 1 }], "x-y": 2 } };
    expect(jsonPath(d, "$.a.b[0].c")).toBe(1);
    expect(jsonPath(d, "$.a['x-y']")).toBe(2);
    expect(jsonPath(d, "$.nope.deeper")).toBeUndefined();
    expect(() => jsonPath(d, "$..c")).toThrow();
  });
  it("redacts known values, sensitive keys, bearer strings and JWTs", () => {
    const out = JSON.stringify(redactValue({ password: "x1", nested: { api_key: "k" }, msg: "hello secretvalue and Bearer abcdefghijkl", jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig" }, ["secretvalue"]));
    for (const leak of ["x1", "secretvalue", "abcdefghijkl", "eyJhbGci"]) expect(out).not.toContain(leak);
  });
  it("flags credential-looking text", () => {
    expect(looksLikeSecret("password: hunter2")).toBe(true);
    expect(looksLikeSecret("Bearer abcdefghijklmnop")).toBe(true);
    expect(looksLikeSecret("List the pets of a shop")).toBe(false);
  });
});
