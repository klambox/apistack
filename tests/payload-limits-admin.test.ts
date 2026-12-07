import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
// @ts-expect-error a browser module with no types
import { classifyPayload, schemaProps, shapeMessage } from "../web/js/payloadshape.js";
import { createCollection, renameCollection } from "../src/core/collection-admin.js";
import { pidAlive, readDiscovery } from "../src/core/discovery.js";
import { exampleSecrets } from "../src/core/example-secrets.js";
import { inputKeyProblem } from "../src/core/payload.js";
import { summarize } from "../src/core/runner.js";
import { MemorySecretStore, secretAccount } from "../src/core/secrets.js";
import { loadWorkspace } from "../src/core/workspace.js";
import { fixture, PASSWORD, TOKEN_VALUE, type Fixture } from "./helpers.js";
import type { Endpoint } from "../src/core/types.js";

const ep = (extra: Record<string, unknown> = {}) => ({ id: "x", method: "POST", path: "/x", requires_human: true, request: { body: { content_type: "application/json", schema: { type: "object", properties: { name: {}, tag: {} } } } }, ...extra }) as unknown as Endpoint;
const raw = (status: number, text: string) => ({ status, ms: 1, headers: { "content-type": "application/json" }, text }) as never;
const base = { id: "r1", at: "now", actor: "human" as const, collection: "c", endpoint: "x", env: "dev" };

describe("payload shape (Issue 1)", () => {
  const ctx = { hasBody: true, useForm: false, method: "POST", bodyProps: ["name", "tag"], formNames: [] as string[] };
  it("asks to wrap when every root key is a body field and there is no body key", () => {
    expect(classifyPayload({ name: "Rex", tag: "a" }, ctx).kind).toBe("wrap");
    expect(shapeMessage(classifyPayload({ name: "Rex" }, ctx), ctx)).toContain("name");
  });
  it("blocks a stray key, naming it, and a mix of fields with path_params or query", () => {
    const c = classifyPayload({ name: "Rex", oops: 1 }, ctx);
    expect(c.kind).toBe("block"); expect(c.unknown).toEqual(["name", "oops"]);
    expect(shapeMessage(c, ctx)).toMatch(/name, oops.*path_params, query and body/);
    expect(classifyPayload({ path_params: {}, name: "Rex" }, ctx).kind).toBe("block");
  });
  it("lets a document with body through, and asks once when a body-endpoint has none", () => {
    expect(classifyPayload({ body: { name: "Rex" } }, ctx).kind).toBe("ok");
    expect(classifyPayload({ query: {} }, ctx).kind).toBe("nobody");
    expect(classifyPayload({}, { ...ctx, method: "GET" }).kind).toBe("ok");
    expect(classifyPayload({}, { ...ctx, hasBody: false }).kind).toBe("ok");
  });
  it("does the same for a form, with the form's field names", () => {
    const f = { hasBody: true, useForm: true, method: "POST", bodyProps: [], formNames: ["Username", "Password"] };
    expect(classifyPayload({ Username: "a", Password: "b" }, f).kind).toBe("wrap");
    expect(classifyPayload({ Username: "a", Nope: "b" }, f).kind).toBe("block");
  });
  it("reads properties through composition", () => {
    expect(schemaProps({ allOf: [{ properties: { a: {} } }, { properties: { b: {} } }], properties: { c: {} } }).sort()).toEqual(["a", "b", "c"]);
  });
  it("the server names the unknown keys, with the body hint when they fit", () => {
    expect(inputKeyProblem(ep(), { name: "Rex" })).toMatch(/Unknown input key: name.*under "body"/);
    expect(inputKeyProblem(ep(), { nope: 1 })).not.toContain("under \"body\"");
    expect(inputKeyProblem(ep(), { body: {}, query: {} })).toBeUndefined();
    expect(inputKeyProblem(ep(), undefined)).toBeUndefined();
  });
  it("a 415 or a vague 400 with no body says the request had none", () => {
    const r = summarize(base, ep(), { method: "POST", url: "http://x/x", hadBody: false }, raw(415, "{}"), []);
    expect(r.drift.join(" ")).toContain("had no body");
    expect(summarize(base, ep(), { method: "POST", url: "u", hadBody: false }, raw(400, '{"error":"A non-empty request body is required."}'), []).drift.join(" ")).toContain("had no body");
    expect(summarize(base, ep(), { method: "POST", url: "u", hadBody: true }, raw(415, "{}"), []).drift.join(" ")).not.toContain("had no body");
    expect(summarize(base, { ...ep(), request: undefined } as Endpoint, { method: "POST", url: "u", hadBody: false }, raw(415, "{}"), []).drift.join(" ")).not.toContain("had no body");
  });
});

describe("through the server", () => {
  let f: Fixture;
  beforeAll(async () => { f = await fixture(); });
  afterAll(async () => { await f.close(); });
  const login = () => f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PASSWORD } });

  it("an agent run with a stray key is refused, naming it, and nothing is sent", async () => {
    await login();
    const before = f.up.hits.length;
    const r = await f.agent("/api/agent/run", { collection: "petstore", endpoint: "pets.create", env: "dev", input: { name: "Rex" } });
    expect(r.json.status).toBe("refused");
    expect(r.json.reason).toMatch(/Unknown input key: name.*under "body"/);
    expect(f.up.hits.length).toBe(before);
  });
  it("a human run with a stray key is an error, not a body-less request", async () => {
    const before = f.up.hits.length;
    const r = await f.ui("/api/ui/run", { collection: "petstore", endpoint: "pets.create", env: "dev", input: { tag: "x" } });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(r.json)).toContain("Unknown input key");
    expect(f.up.hits.length).toBe(before);
  });
  it("a run with body still works", async () => {
    const r = await f.ui("/api/ui/run", { collection: "petstore", endpoint: "pets.create", env: "dev", input: { body: { name: "Rex" } } });
    expect(r.status).toBe(200);
    expect(f.up.hits.at(-1)?.body).toContain("Rex");
  });

  it("keeps the limit configurable, drift and learning on the whole response, the whole text for the human only", async () => {
    await login();
    const items = Array.from({ length: 400 }, (_, i) => ({ id: i, name: "n".repeat(20), token: "leak-" + i }));
    f.up.setPetBody({ id: 7, name: "Rex", items, owner: { password: "p-secret-value" } });
    const yaml = join(f.ws, "apistack.yaml");
    writeFileSync(yaml, readFileSync(yaml, "utf8").replace("environments:", "limits:\n  response_chars: 2000\nenvironments:"));
    const r = (await f.ui("/api/ui/run", { collection: "petstore", endpoint: "pets.get", env: "dev", input: { path_params: { petId: 7 } } })).json;
    expect(r.truncated).toBe(true);
    expect(r.shown).toBe(2000);
    expect(r.size).toBeGreaterThan(20_000);
    expect(String(r.body).length).toBe(2000);
    // the stored record the agent reads has the cut copy and the real size, never the whole
    const stored = readFileSync(join(f.ws, "runs", `${r.id}.json`), "utf8");
    expect(stored).not.toContain("full");
    expect(stored.length).toBeLessThan(20_000);
    const viaAgent = (await f.agent(`/api/agent/run?id=${r.id}`)).json;
    expect(viaAgent.truncated).toBe(true); expect(viaAgent.size).toBe(r.size);
    // the human can fetch the whole masked response, and the secrets are masked in it
    const whole = await fetch(f.srv.url + `/api/ui/run-full?id=${r.id}`, { headers: { "x-apistack-token": f.srv.uiToken } });
    const text = await whole.text();
    expect(whole.status).toBe(200);
    expect(text.length).toBe(r.size);
    expect(text).not.toContain("leak-1");
    expect(text).not.toContain("p-secret-value");
    expect(text).not.toContain(TOKEN_VALUE);
    expect(readFileSync(join(f.ws, "audit.log"), "utf8")).toContain("full_response_read");
    // the agent has no route to it
    const agentTry = await fetch(f.srv.url + `/api/ui/run-full?id=${r.id}`);
    expect(agentTry.status).toBeGreaterThanOrEqual(400);
    // schema learning saw the whole response, not a cut string
    const obs = JSON.parse(readFileSync(join(f.ws, "collections", "petstore", "observed", "pets.get.json"), "utf8"));
    expect(JSON.stringify(obs.responses["200"].node)).toContain("owner");
  });
});

describe("example passwords", () => {
  it("finds a real value under a password field and skips placeholders", () => {
    expect(exampleSecrets(ep({ examples: [{ body: { Username: "alice", Password: "hunter2" } }] }))).toEqual(["examples[0].body.Password"]);
    expect(exampleSecrets(ep({ examples: [{ body: { Password: "<password>" } }, { body: { password: "" } }, { body: { password: "{{pw}}" } }] }))).toEqual([]);
    expect(exampleSecrets(ep({ request: { body: { example: { secret: "abc" }, schema: {} } } }))).toEqual(["request.body.example.secret"]);
    expect(exampleSecrets(ep({ request: { body: { schema: { properties: { code: { format: "password" } } } } }, examples: [{ body: { code: "1234" } }] }))).toEqual(["examples[0].body.code"]);
  });
  it("warns when loading, and a login endpoint cannot save one", async () => {
    const f = await fixture();
    try {
      const file = join(f.ws, "collections", "petstore", "endpoints", "pets.create.yaml");
      writeFileSync(file, readFileSync(file, "utf8") + "examples:\n  - body: { name: Rex, password: hunter2 }\n");
      const w = loadWorkspace(f.ws);
      expect(w.warnings.some((x) => x.includes("pets.create.yaml") && x.includes("password"))).toBe(true);
      expect(w.problems).toEqual([]);
      const login = parse(readFileSync(join(f.ws, "collections", "petstore", "endpoints", "auth.login.yaml"), "utf8"));
      const src = await f.ui(`/api/ui/endpoint?collection=petstore&id=${login.id}`);
      const r = await f.ui("/api/ui/endpoint/patch", { collection: "petstore", id: login.id, base_hash: src.json.hash, patch: { examples: [{ body: { Username: "a", Password: "real-one" } }] } });
      expect(JSON.stringify(r.json)).toMatch(/cannot hold a password/);
      expect(readFileSync(join(f.ws, "collections", "petstore", "endpoints", "auth.login.yaml"), "utf8")).not.toContain("real-one");
    } finally { await f.close(); }
  });
});

describe("discovery file", () => {
  it("is stale when its process is gone", () => {
    const ws = mkdtempSync(join(tmpdir(), "apistack-disc-"));
    writeFileSync(join(ws, ".apistack-server.json"), JSON.stringify({ url: "http://127.0.0.1:1", pid: 2_147_000_000 }));
    expect(readDiscovery(ws)?.stale).toBe(true);
    writeFileSync(join(ws, ".apistack-server.json"), JSON.stringify({ url: "http://127.0.0.1:1", pid: process.pid }));
    expect(readDiscovery(ws)?.stale).toBe(false);
    expect(pidAlive(process.pid)).toBe(true);
    expect(readDiscovery(join(ws, "nope"))).toBeNull();
    rmSync(ws, { recursive: true, force: true });
  });
});

describe("collection create and rename", () => {
  let ws: string;
  const put = (rel: string, text: string) => { mkdirSync(join(ws, rel, ".."), { recursive: true }); writeFileSync(join(ws, rel), text); };
  beforeAll(() => {
    ws = mkdtempSync(join(tmpdir(), "apistack-ren-"));
    put("apistack.yaml", "schema_version: 1\nname: t\nenvironments:\n  - { id: dev, name: dev, url: 'http://localhost:1' }\n  - { id: prod, name: prod, url: 'http://localhost:2' }\n");
    put("collections/old/collection.yaml", "schema_version: 1\nname: old\nauth_profiles:\n  user: { type: bearer, login_endpoint: auth.login }\n");
    put("collections/old/endpoints/auth.login.yaml", "schema_version: 1\nid: auth.login\nmethod: POST\npath: /login\nrequires_human: true\nrole: login\nauth: { none: true }\n");
    put("collections/old/endpoints/a.yaml", "schema_version: 1\nid: a\nmethod: GET\npath: /a\nrequires_human: true\n");
    put("collections/old/observed/a.json", "{}");
    put("collections/other/collection.yaml", "schema_version: 1\nname: other\nauth_profiles:\n  borrowed: { type: bearer, auth_from: old/user }\n");
    put("flows/f.yaml", "schema_version: 1\nid: f\nsteps:\n  - { id: s1, endpoint: old/a }\n");
    put("runs/r1.json", JSON.stringify({ id: "r1", collection: "old", endpoint: "a" }));
    put("runs/r2.json", JSON.stringify({ id: "r2", collection: "other", endpoint: "z" }));
    put("approvals/p1.json", JSON.stringify({ id: "p1", collection: "old", endpoint: "a", status: "pending" }));
    put("inbox/i1.yaml", "schema_version: 1\nid: i1\ncreated_at: '2026-01-01T00:00:00Z'\nactor: ai\nkind: notice\ntype: x\ntarget: { collection: old }\nstatus: new\n");
  });
  afterAll(() => { rmSync(ws, { recursive: true, force: true }); });

  it("moves the folder, the name, saved logins, runs, approvals, flows, inbox, borrowed profiles and audits it", async () => {
    const store = new MemorySecretStore();
    await store.set(secretAccount("t", "old", "user", "dev"), "TOKEN-DEV");
    await store.set(secretAccount("t", "old", "user", "prod"), "TOKEN-PROD");
    const rep = await renameCollection(ws, "old", "new-name", store);
    expect(rep.credentials).toBe(2);
    expect(existsSync(join(ws, "collections", "old"))).toBe(false);
    expect(existsSync(join(ws, "collections", "new-name", "observed", "a.json"))).toBe(true);
    expect(parse(readFileSync(join(ws, "collections", "new-name", "collection.yaml"), "utf8")).name).toBe("new-name");
    expect(await store.get(secretAccount("t", "new-name", "user", "dev"))).toBe("TOKEN-DEV");
    expect(await store.get(secretAccount("t", "new-name", "user", "prod"))).toBe("TOKEN-PROD");
    expect(await store.get(secretAccount("t", "old", "user", "dev"))).toBeUndefined();
    expect(JSON.parse(readFileSync(join(ws, "runs", "r1.json"), "utf8")).collection).toBe("new-name");
    expect(JSON.parse(readFileSync(join(ws, "runs", "r2.json"), "utf8")).collection).toBe("other");
    const ap = JSON.parse(readFileSync(join(ws, "approvals", "p1.json"), "utf8"));
    expect(ap.collection).toBe("new-name"); expect(ap.status).toBe("stale");
    expect(readFileSync(join(ws, "flows", "f.yaml"), "utf8")).toContain("new-name/a");
    expect(readFileSync(join(ws, "inbox", "i1.yaml"), "utf8")).toContain("collection: new-name");
    expect(readFileSync(join(ws, "collections", "other", "collection.yaml"), "utf8")).toContain("new-name/user");
    expect(readFileSync(join(ws, "audit.log"), "utf8")).toContain("collection_renamed");
    expect(rep.warnings.join(" ")).toMatch(/browser/);
    const w = loadWorkspace(ws);
    expect(w.problems).toEqual([]);
    expect(w.collections.map((c) => c.meta.name).sort()).toEqual(["new-name", "other"]);
  });
  it("refuses a taken name, a bad name, an unknown collection, a locked vault and a running server", async () => {
    const store = new MemorySecretStore();
    await expect(renameCollection(ws, "other", "new-name", store)).rejects.toThrow(/already a folder/);
    await expect(renameCollection(ws, "other", "Bad Name", store)).rejects.toThrow(/lowercase/);
    await expect(renameCollection(ws, "nope", "zzz", store)).rejects.toThrow(/No collection/);
    const locked = Object.assign(new MemorySecretStore(), { isLocked: () => true });
    await expect(renameCollection(ws, "other", "zzz", locked)).rejects.toThrow(/locked/);
    writeFileSync(join(ws, ".apistack-server.json"), JSON.stringify({ url: "http://127.0.0.1:1", pid: process.pid }));
    await expect(renameCollection(ws, "other", "zzz", store)).rejects.toThrow(/server for this workspace is running/);
    rmSync(join(ws, ".apistack-server.json"));
  });
  it("creates a collection, with a login profile on request", () => {
    const r = createCollection(ws, "v4", { title: "V4", basePath: "/api/v4/", environment: "dev", loginFromImport: true });
    const c = parse(readFileSync(r.file, "utf8"));
    expect(c).toMatchObject({ name: "v4", title: "V4", base_path: "/api/v4", environment: "dev", default_auth_profile: "user" });
    expect(c.auth_profiles.user.login_endpoint).toBe("auth.login");
    expect(() => createCollection(ws, "v4")).toThrow(/already exists/);
    expect(() => createCollection(ws, "Bad")).toThrow(/lowercase/);
    expect(() => createCollection(ws, "v5", { environment: "nope" })).toThrow(/No environment/);
    expect(readdirSync(join(ws, "collections"))).toContain("v4");
  });
});
