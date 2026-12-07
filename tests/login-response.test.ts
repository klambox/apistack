import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, type Fixture } from "./helpers.js";

/** A login server whose answer the test chooses. */
let answer: { status: number; body: unknown } = { status: 200, body: {} };
let srv: Server; let f: Fixture;
const PW = "Typed-pw-90210", JWT = "opaque-JWT-value-778899";

beforeAll(async () => {
  f = await fixture();
  srv = createServer((req, res) => { req.resume(); req.on("end", () => { res.writeHead(answer.status, { "content-type": "application/json", "set-cookie": "sid=abc" }); res.end(JSON.stringify(answer.body)); }); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const col = join(f.ws, "apistack.yaml");
  writeFileSync(col, readFileSync(col, "utf8").replace(f.up.url, base));
});
afterAll(async () => { await f.close(); await new Promise((r) => { srv.close(() => r(null)); srv.closeAllConnections(); }); });

const login = () => f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PW } });
const disk = () => { const out: string[] = []; const walk = (d: string) => { for (const e of (readdirSync(d, { withFileTypes: true }))) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else out.push(readFileSync(p, "utf8")); } }; walk(f.ws); return out.join("\n"); };

const asKeychain = () => Object.defineProperty(f.secrets, "kind", { value: "keychain", configurable: true });
const asMemory = () => Object.defineProperty(f.secrets, "kind", { value: "memory", configurable: true });

describe("login shows a masked response (system keychain)", () => {
  beforeAll(asKeychain);
  it("returns status, time and a body without the token", async () => {
    answer = { status: 200, body: { access_token: JWT, expires_in: 3600, user: { name: "Alice" } } };
    const r = await login();
    expect(r.json.ok).toBe(true);
    expect(r.json.response).toMatchObject({ status: 200 });
    expect(typeof r.json.response.ms).toBe("number");
    expect(r.json.response.body.user).toEqual({ name: "Alice" });
    expect(JSON.stringify(r.json)).not.toContain(JWT);
    expect(r.json.response.headers["set-cookie"]).toBeUndefined();
  });

  it("masks the token by value even under an unusual key", async () => {
    const col = join(f.ws, "collections", "petstore", "collection.yaml");
    writeFileSync(col, readFileSync(col, "utf8").replace('path: "$.access_token"', 'path: "$.data.jwt"'));
    answer = { status: 200, body: { data: { jwt: JWT, echo: `got ${JWT}` } } };
    const r = await login();
    expect(r.json.ok).toBe(true);
    expect(JSON.stringify(r.json)).not.toContain(JWT);
  });

  it("shows the error body of a rejected login", async () => {
    answer = { status: 401, body: { error: "bad credentials" } };
    const r = await login();
    expect(r.json.ok).toBe(false);
    expect(r.json.response).toMatchObject({ status: 401, body: { error: "bad credentials" } });
  });

  it("shows the response, and says so, when no token is found at the configured path", async () => {
    answer = { status: 200, body: { data: { other: "x" }, token_here: JWT } };
    const r = await login();
    expect(r.json.ok).toBe(false);
    expect(r.json.message).toContain("token_extract.path");
    expect(r.json.response.body.data).toEqual({ other: "x" });
    expect(JSON.stringify(r.json.response)).not.toContain(JWT);   // "token_here" is masked by its name as well
  });

  it("never writes the response, the token or the typed password to the workspace, and creates no run file", async () => {
    answer = { status: 200, body: { data: { jwt: JWT } } };
    await login();
    const text = disk();
    expect(text).not.toContain(JWT);
    expect(text).not.toContain(PW);
    const runs = join(f.ws, "runs");
    expect(existsSync(runs) ? readdirSync(runs).length : 0).toBe(0);
  });
});

describe("login response when the tool holds the token itself (session-only or unlocked file)", () => {
  beforeAll(asMemory);
  it("shows the token, masks the typed password, and audits the reveal", async () => {
    answer = { status: 200, body: { data: { jwt: JWT }, access_token: JWT, echo: `pw ${PW}` } };
    const r = await login();
    expect(r.json.ok).toBe(true);
    expect(r.json.response.revealed).toBe(true);
    expect(r.json.response.body.access_token).toBe(JWT);
    expect(r.json.response.body.data.jwt).toBe(JWT);
    expect(JSON.stringify(r.json)).not.toContain(PW);
    expect(readFileSync(join(f.ws, "audit.log"), "utf8")).toContain("login_response");
  });
  it("does not mark a rejected login as revealed and still writes no token to disk or runs/", async () => {
    answer = { status: 401, body: { error: "no" } };
    const r = await login();
    expect(r.json.response.revealed).toBeUndefined();
    const text = disk();
    expect(text).not.toContain(JWT);
    const runs = join(f.ws, "runs");
    expect(existsSync(runs) ? readdirSync(runs).length : 0).toBe(0);
  });
});
