import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, type Fixture } from "./helpers.js";
import { resolveRequest } from "../src/core/runner.js";
import { loadWorkspace } from "../src/core/workspace.js";

let f: Fixture;
beforeAll(async () => { f = await fixture(); });
afterAll(async () => { await f.close(); });

const get = (collection: string, id: string) => f.ui(`/api/ui/endpoint?collection=${collection}&id=${id}`);

describe("per-endpoint path prefix", () => {
  const env = { id: "dev", name: "dev", url: "https://api.example.test" };
  const col = { schema_version: 1 as const, name: "c", base_path: "/v3" };
  const ep = (extra: object) => ({ schema_version: 1 as const, id: "x", method: "POST" as const, path: "/api/login", requires_human: true, ...extra });
  it("inherits the collection prefix when absent, drops it for an empty string, replaces it for a custom one", () => {
    expect(resolveRequest(col, ep({}), env).url).toBe("https://api.example.test/v3/api/login");
    expect(resolveRequest(col, ep({ base_path: "" }), env).url).toBe("https://api.example.test/api/login");
    expect(resolveRequest(col, ep({ base_path: "/v2" }), env).url).toBe("https://api.example.test/v2/api/login");
  });
  it("keeps an empty prefix through a save from the UI", async () => {
    const before = await get("petstore", "pets.create");
    const r = await f.ui("/api/ui/endpoint/patch", { collection: "petstore", id: "pets.create", patch: { base_path: "" }, base_hash: before.json.hash });
    expect(r.json.problems).toEqual([]);
    expect((await get("petstore", "pets.create")).json.endpoint.base_path).toBe("");
    const clear = await f.ui("/api/ui/endpoint/patch", { collection: "petstore", id: "pets.create", patch: { base_path: null }, base_hash: r.json.hash });
    expect(clear.json.changed).toEqual(["base_path"]);
    expect((await get("petstore", "pets.create")).json.endpoint.base_path).toBeUndefined();
  });
  it("rejects a prefix without a leading slash", async () => {
    const before = await get("petstore", "pets.create");
    const r = await f.ui("/api/ui/endpoint/patch", { collection: "petstore", id: "pets.create", patch: { base_path: "v2" }, base_hash: before.json.hash });
    expect(r.json.problems.length).toBeGreaterThan(0);
  });
});

describe("new endpoint templates", () => {
  it("creates a login endpoint outside the prefix and wires the collection's login once", async () => {
    expect((await f.ui("/api/ui/collections/create", { name: "fresh", base_path: "/v3", environment: "dev" })).status).toBe(200);
    const r = await f.ui("/api/ui/endpoint/create", { collection: "fresh", id: "auth.login", method: "POST", path: "/api/login", body: "multipart", login: true, no_prefix: true, wire_login: true });
    expect(r.json).toMatchObject({ id: "auth.login", wired: "default" });
    const w = loadWorkspace(f.ws);
    const c = w.collections.find((x) => x.meta.name === "fresh")!;
    const ep = c.endpoints[0];
    expect(ep).toMatchObject({ role: "login", base_path: "", auth: { none: true }, requires_human: true });
    expect((ep.request as any).body.content_type).toBe("multipart/form-data");
    expect((ep.request as any).body.schema.properties.Password.format).toBe("password");
    expect(c.meta.auth_profiles?.default?.login_endpoint).toBe("auth.login");
    expect(c.meta.default_auth_profile).toBe("default");
    expect(resolveRequest(c.meta, ep, w.meta.environments[0]).url.endsWith("/api/login")).toBe(true);
    expect(resolveRequest(c.meta, ep, w.meta.environments[0]).url).not.toContain("/v3");
    // A second login endpoint never replaces the profile that exists.
    const again = await f.ui("/api/ui/endpoint/create", { collection: "fresh", id: "auth.login2", method: "POST", path: "/api/login2", login: true, wire_login: true });
    expect(again.json.wired).toBeUndefined();
    expect(loadWorkspace(f.ws).collections.find((x) => x.meta.name === "fresh")!.meta.auth_profiles?.default?.login_endpoint).toBe("auth.login");
  });
  it("starts a plain endpoint with a form body or none", async () => {
    await f.ui("/api/ui/endpoint/create", { collection: "fresh", id: "orders.form", method: "POST", path: "/orders", body: "urlencoded" });
    await f.ui("/api/ui/endpoint/create", { collection: "fresh", id: "orders.list", method: "GET", path: "/orders", body: "none" });
    const c = loadWorkspace(f.ws).collections.find((x) => x.meta.name === "fresh")!;
    expect((c.endpoints.find((e) => e.id === "orders.form")!.request as any).body.content_type).toBe("application/x-www-form-urlencoded");
    expect(c.endpoints.find((e) => e.id === "orders.list")!.request).toBeUndefined();
    expect((await f.ui("/api/ui/endpoint/create", { collection: "fresh", id: "bad", method: "POST", path: "/b", body: "xml" })).status).toBe(400);
  });
});

describe("delete endpoint", () => {
  it("is refused for the agent routes and without the session token", async () => {
    const res = await fetch(f.srv.url + "/api/ui/endpoint/delete", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
  });
  it("refuses while a login profile uses the endpoint", async () => {
    const h = (await get("fresh", "auth.login")).json.hash;
    const r = await f.ui("/api/ui/endpoint/delete", { collection: "fresh", id: "auth.login", base_hash: h });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(existsSync(join(f.ws, "collections", "fresh", "endpoints", "auth.login.yaml"))).toBe(true);
  });
  it("refuses a stale hash, then moves the file to .trash", async () => {
    expect((await f.ui("/api/ui/endpoint/delete", { collection: "fresh", id: "orders.list", base_hash: "nope" })).status).toBeGreaterThanOrEqual(400);
    const h = (await get("fresh", "orders.list")).json.hash;
    const r = await f.ui("/api/ui/endpoint/delete", { collection: "fresh", id: "orders.list", base_hash: h });
    expect(r.status).toBe(200);
    expect(existsSync(join(f.ws, "collections", "fresh", "endpoints", "orders.list.yaml"))).toBe(false);
    const kept = readdirSync(join(f.ws, ".trash", "fresh"));
    expect(kept.some((n) => n.startsWith("orders.list."))).toBe(true);
    expect(readFileSync(join(f.ws, ".trash", "fresh", kept.find((n) => n.startsWith("orders.list."))!), "utf8")).toContain("id: orders.list");
    expect(loadWorkspace(f.ws).collections.find((x) => x.meta.name === "fresh")!.endpoints.some((e) => e.id === "orders.list")).toBe(false);
  });
});
