import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renameCollection } from "../src/core/collection-admin.js";
import { fixture, PASSWORD, type Fixture } from "./helpers.js";

describe("saved payloads", () => {
  let f: Fixture;
  beforeAll(async () => { f = await fixture(); }, 30_000);
  afterAll(async () => { await f.close(); });

  const at = (ep = "pets.create") => ({ collection: "petstore", endpoint: ep });
  const list = async (ep = "pets.create") => (await f.ui(`/api/ui/payloads?collection=petstore&endpoint=${ep}`)).json;
  const save = (body: object, ep = "pets.create") => f.ui("/api/ui/payload/save", { ...at(ep), ...body });
  const dir = (ep = "pets.create") => join(f.ws, "payloads", "petstore", ep);

  it("saves exactly what was written, updates with the hash, and refuses a stale one", async () => {
    const made = await save({ name: "Big dog", tags: ["smoke"], request: { body: { name: "Rex", password: "kept-as-typed" } } });
    expect(made.status).toBe(200);
    expect(made.json.id).toMatch(/^big-dog-[0-9a-f]{6}$/);
    const file = join(dir(), `${made.json.id}.yaml`);
    expect(parse(readFileSync(file, "utf8")).request.body.password).toBe("kept-as-typed");
    const again = await save({ id: made.json.id, base_hash: made.json.hash, name: "Bigger dog", request: { body: { name: "Max" } } });
    expect(again.status).toBe(200);
    const [p] = (await list()).payloads;
    expect([p.name, p.saved_by, p.request.body.name]).toEqual(["Bigger dog", "human", "Max"]);
    expect((await save({ id: made.json.id, base_hash: made.json.hash, name: "x", request: {} })).status).toBe(500);
    const cols = (await f.ui("/api/ui/collections")).json.collections;
    expect(cols[0].endpoints.find((e: { id: string }) => e.id === "pets.create").payloads).toBe(1);
  });

  it("refuses paths that leave the folder, unknown endpoints and credential headers", async () => {
    expect((await save({ name: "x", request: {} }, "../../etc")).status).toBe(500);
    expect((await save({ id: "../../x", base_hash: "h", name: "x", request: {} })).status).toBe(500);
    expect((await f.ui("/api/ui/payload/delete", { ...at(), id: "../../apistack" })).status).toBe(500);
    expect((await save({ name: "x", request: { headers: { Authorization: "Bearer abc" } } })).json.error).toContain("credential header");
    expect((await save({ name: "x", request: { nonsense: 1 } })).status).toBe(500);
    expect(existsSync(join(f.ws, "apistack.yaml"))).toBe(true);
  });

  it("never keeps a payload for a login endpoint", async () => {
    const login = (await f.ui("/api/ui/collections")).json.collections[0].endpoints.find((e: { role?: string }) => e.role === "login");
    const r = await save({ name: "x", request: { body: { username: "alice", password: PASSWORD } } }, login.id);
    expect(r.json.error).toContain("login endpoint");
    expect(await list(login.id)).toMatchObject({ login: true, payloads: [], examples: [] });
    expect(existsSync(dir(login.id))).toBe(false);
  });

  it("lets an AI save plain data, never a credential, and shows it secret fields blanked", async () => {
    const bad = await f.agent("/api/agent/payload", { ...at(), name: "x", request: { body: { password: "hunter2-real" } } });
    expect(bad.json.error).toContain("credential");
    const ok = await f.agent("/api/agent/payload", { ...at(), name: "From the agent", request: { body: { name: "Bo" } } });
    expect(ok.status).toBe(200);
    const mine = await save({ name: "Has a secret", request: { body: { name: "S", password: "do-not-show" } } });
    const seen = (await f.agent(`/api/agent/payload?collection=petstore&endpoint=pets.create&id=${mine.json.id}`)).json;
    expect(seen.request.body).toEqual({ name: "S", password: "[redacted]" });
    const listed = (await f.agent("/api/agent/payloads?collection=petstore&endpoint=pets.create")).json.payloads;
    expect(JSON.stringify(listed)).not.toContain("do-not-show");
    const over = await f.agent("/api/agent/payload", { ...at(), id: mine.json.id, base_hash: seen.hash, request: { body: { name: "T" } } });
    expect(over.json.error).toContain("secret fields");
  });

  it("reports a file that does not load instead of hiding it", async () => {
    writeFileSync(join(dir(), "broken.yaml"), "name: only\n");
    expect((await list()).problems.join(" ")).toContain("broken.yaml");
    expect((await f.agent("/api/agent/info")).json.problems.join(" ")).toContain("broken.yaml");
  });

  it("moves a deleted payload to .trash", async () => {
    const made = await save({ name: "Gone", request: {} });
    expect((await f.ui("/api/ui/payload/delete", { ...at(), id: made.json.id })).status).toBe(200);
    expect(existsSync(join(dir(), `${made.json.id}.yaml`))).toBe(false);
    expect(readdirSync(join(f.ws, ".trash", "petstore", "payloads", "pets.create")).some((n) => n.startsWith(made.json.id))).toBe(true);
  });

  it("takes the payloads with a deleted endpoint and a deleted folder", async () => {
    await f.ui("/api/ui/endpoint/create", { collection: "petstore", id: "tmp.one", method: "POST", path: "/tmp" });
    await save({ name: "one", request: {} }, "tmp.one");
    const src = (await f.ui("/api/ui/endpoint?collection=petstore&id=tmp.one")).json;
    expect((await f.ui("/api/ui/endpoint/delete", { collection: "petstore", id: "tmp.one", base_hash: src.hash })).status).toBe(200);
    expect(existsSync(dir("tmp.one"))).toBe(false);
    await f.ui("/api/ui/folder/create", { collection: "petstore", folder: "scratch" });
    await f.ui("/api/ui/endpoint/create", { collection: "petstore", id: "tmp.two", method: "POST", path: "/tmp2", folder: "scratch" });
    await save({ name: "two", request: {} }, "tmp.two");
    expect((await f.ui("/api/ui/folder/delete", { collection: "petstore", folder: "scratch", with_endpoints: true })).status).toBe(200);
    expect(existsSync(dir("tmp.two"))).toBe(false);
    expect(readdirSync(join(f.ws, ".trash", "petstore", "payloads")).filter((n) => n.startsWith("tmp.")).length).toBe(2);
  });

  it("keeps the payloads with a renamed collection", async () => {
    const before = readdirSync(dir()).length;
    await f.srv.close();   // a rename needs the server stopped
    const rep = await renameCollection(f.ws, "petstore", "petshop", f.secrets);
    expect(rep.payloads).toBeGreaterThan(0);
    expect(readdirSync(join(f.ws, "payloads", "petshop", "pets.create")).length).toBe(before);
    expect(existsSync(join(f.ws, "payloads", "petstore"))).toBe(false);
  });
});

describe("payload lists on a large workspace", () => {
  let f: Fixture;
  beforeAll(async () => { f = await fixture(); }, 30_000);
  afterAll(async () => { await f.close(); });

  it("reads each payload file once while it is unchanged, and again after an edit", async () => {
    const made = await f.ui("/api/ui/payload/save", { collection: "petstore", endpoint: "pets.create", name: "Cached", request: { body: { name: "Rex" } } });
    const read = async () => (await f.ui("/api/ui/payloads?collection=petstore&endpoint=pets.create")).json.payloads.find((p: { id: string }) => p.id === made.json.id);
    expect((await read()).request.body.name).toBe("Rex");
    expect((await read()).request.body.name).toBe("Rex");
    const edited = await f.ui("/api/ui/payload/save", { collection: "petstore", endpoint: "pets.create", id: made.json.id, base_hash: made.json.hash, name: "Cached", request: { body: { name: "Max" } } });
    expect(edited.status).toBe(200);
    expect((await read()).request.body.name).toBe("Max");
  });
});

describe("an older apistack in a newer workspace", () => {
  let f: Fixture;
  beforeAll(async () => { f = await fixture(); }, 30_000);
  afterAll(async () => { await f.close(); });

  it("shows the payloads as they are and converts nothing: no numbers, no examples moved", async () => {
    const made = await f.ui("/api/ui/payload/save", { collection: "petstore", endpoint: "pets.create", name: "Plain", request: { body: { name: "Rex" } } });
    const file = join(f.ws, "payloads", "petstore", "pets.create", `${made.json.id}.yaml`);
    writeFileSync(file, readFileSync(file, "utf8").replace(/^number: \d+\r?\n/m, ""));
    writeFileSync(join(f.ws, ".apistack-version.json"), JSON.stringify({ version: 1, tool: "999.0.0" }));
    const endpointFile = join(f.ws, "collections", "petstore", "endpoints", "pets.get.yaml");
    writeFileSync(endpointFile, readFileSync(endpointFile, "utf8") + "examples:\n  - { path_params: { petId: 7 } }\n");
    const endpointBefore = readFileSync(endpointFile, "utf8");
    const listed = await f.ui("/api/ui/payloads?collection=petstore&endpoint=pets.create");
    expect(listed.status).toBe(200);
    expect(listed.json.payloads.find((p: { id: string }) => p.id === made.json.id).number).toBeUndefined();
    await f.ui("/api/ui/payload-index");
    expect((await f.ui("/api/ui/payloads?collection=petstore&endpoint=pets.get")).json.examples).toHaveLength(1);
    expect(readFileSync(file, "utf8")).not.toMatch(/^number:/m);
    expect(readFileSync(endpointFile, "utf8")).toBe(endpointBefore);
    expect((await f.agent("/api/agent/info")).json.tool_outdated).toContain("npx klambox apistack update");
  });
});
