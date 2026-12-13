import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, PASSWORD, TOKEN_VALUE, type Fixture } from "./helpers.js";
import { checkAddress, declaredSecret, idOf, MAX_ITEMS, MAX_VALUE_CHARS } from "../src/core/watch.js";
import { jsonPath } from "../src/core/jsonpath.js";

let f: Fixture;
beforeAll(async () => {
  f = await fixture();
  await f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PASSWORD } });
});
afterAll(async () => { await f.close(); });

const add = (root: string, path: string, over: Record<string, unknown> = {}) => f.ui("/api/ui/watch/add", { collection: "petstore", endpoint: "pets.get", env: "dev", root, path, ...over });
const list = async () => (await f.ui("/api/ui/watches")).json as any[];
const runPet = () => f.ui("/api/ui/run", { collection: "petstore", endpoint: "pets.get", env: "dev", input: { path_params: { petId: 7 } } });
const watchFiles = () => { const d = join(process.env.APISTACK_CONFIG_DIR!, "watch"); return existsSync(d) ? readdirSync(d).map((n) => readFileSync(join(d, n), "utf8")) : []; };

describe("addresses", () => {
  it("accepts request and response paths, and refuses headers, secret keys and anything unparsable", () => {
    for (const [root, p] of [["response", "$.body.id"], ["response", "$.body['a-b'].c"], ["response", "$.body.items[0].sku"], ["request", "$.path_params.petId"], ["request", "$.query.q"], ["request", "$.body.name"]]) expect(checkAddress(root, p), p).toBeUndefined();
    for (const [root, p] of [["request", "$.headers.Authorization"], ["request", "$.body.password"], ["request", "$.body['api_key']"], ["request", "$.body.auth.token.value"], ["response", "$.headers.x"], ["response", "$.status"], ["nope", "$.body"], ["response", "$.body..id"], ["response", "$.body[?(@.a)]"], ["response", "body.id"]]) expect(checkAddress(root, p), p).toBeTruthy();
  });
  it("the same address always gets the same id", () => {
    const a = { collection: "c", endpoint: "e", env: "dev", root: "response" as const, path: "$.body.id" };
    expect(idOf(a)).toBe(idOf({ ...a })); expect(idOf(a)).not.toBe(idOf({ ...a, env: "staging" })); expect(idOf(a)).not.toBe(idOf({ ...a, collection: "d" }));
  });
});

describe("watching", () => {
  it("is empty at first, and nothing is written until something is watched", async () => {
    expect(await list()).toEqual([]);
    expect(watchFiles()).toEqual([]);
  });
  it("adds a watch with no value yet, and a repeat is the same watch", async () => {
    const a = await add("response", "$.body.id");
    expect(a.status).toBe(200); expect(a.json).toMatchObject({ collection: "petstore", endpoint: "pets.get", env: "dev", root: "response", path: "$.body.id", pinned: false });
    expect(a.json.value).toBeUndefined();
    const b = await add("response", "$.body.id");
    expect(b.json.id).toBe(a.json.id); expect(await list()).toHaveLength(1);
  });
  it("refuses a header or secret path, a made-up endpoint and a bad body", async () => {
    expect((await add("request", "$.body.password")).status).toBe(400);
    expect((await add("request", "$.headers.Authorization")).status).toBe(400);
    expect((await add("response", "$.body.id", { endpoint: "nope.nope" })).status).toBe(404);
    expect((await add("response", "$.body.id", { env: "../x" })).status).toBe(404);
    expect((await add("response", "$.body.id", { collection: "a/b" })).status).toBe(404);
  });
  it("needs the UI token", async () => {
    expect((await f.agent("/api/ui/watches")).status).toBe(401);
    expect((await f.agent("/api/ui/watch/add", { collection: "petstore", endpoint: "pets.get", env: "dev", root: "response", path: "$.body.id" })).status).toBe(401);
  });
  it("learns the value from a run the human makes", async () => {
    await add("response", "$.body.name");
    const r = await runPet();
    expect(r.status).toBe(200);
    const items = await list();
    expect(items.find((x) => x.path === "$.body.id")?.value).toBe(7);
    expect(items.find((x) => x.path === "$.body.name")).toMatchObject({ value: "Rex", status: 200, run: r.json.id });
  });
  it("starts a new watch from the newest human run", async () => {
    const a = await add("response", "$.body.name", { env: "dev" });
    expect(a.json.value).toBe("Rex");
  });
  it("keeps the last good value when the response lacks the path or the run fails", async () => {
    f.up.setPetBody({ other: 1 });
    await runPet();
    let items = await list();
    expect(items.find((x) => x.path === "$.body.name")).toMatchObject({ value: "Rex", note: "not in the last run, showing the last good value" });
    f.up.setPetBody({ id: 8, name: "Fido" });
    await runPet();
    items = await list();
    expect(items.find((x) => x.path === "$.body.name")).toMatchObject({ value: "Fido" }); expect(items.find((x) => x.path === "$.body.name").note).toBeUndefined();
    // a failing run: pets.get for an unknown pet comes back 404 from the fake shop
    await f.ui("/api/ui/run", { collection: "petstore", endpoint: "pets.get", env: "dev", input: { path_params: { petId: 99 } } });
    items = await list();
    expect(items.find((x) => x.path === "$.body.name")).toMatchObject({ value: "Fido", status: 200, note: "last run failed (404), showing the last good value" });
  });
  it("an agent run changes nothing", async () => {
    const before = JSON.stringify(await list());
    f.up.setPetBody({ id: 1, name: "ByAgent" });
    await f.agent("/api/agent/run", { collection: "petstore", endpoint: "pets.get", env: "dev", input: { path_params: { petId: 7 } } });
    expect(JSON.stringify(await list())).toBe(before);
  });
  it("pins, unpins and removes one watch, then clears all", async () => {
    const items = await list();
    const id = items[0].id;
    expect((await f.ui("/api/ui/watch/pin", { id, pinned: true })).json.pinned).toBe(true);
    expect((await list()).find((x) => x.id === id).pinned).toBe(true);
    expect((await f.ui("/api/ui/watch/pin", { id: "nope", pinned: true })).status).toBe(404);
    expect((await f.ui("/api/ui/watch/remove", { id })).json.removed).toBe(true);
    expect((await f.ui("/api/ui/watch/remove", { id })).json.removed).toBe(false);
    const n = (await list()).length;
    expect((await f.ui("/api/ui/watch/clear", {})).json.removed).toBe(n);
    expect(await list()).toEqual([]);
  });
  it("stores a secret that came back in a response redacted, never the token", async () => {
    await add("response", "$.body.note");
    f.up.setPetBody({ id: 7, note: `echo Bearer ${TOKEN_VALUE}` });
    await runPet();
    const it = (await list()).find((x) => x.path === "$.body.note");
    expect(JSON.stringify(it)).not.toContain(TOKEN_VALUE);
    expect(watchFiles().join("\n")).not.toContain(TOKEN_VALUE);
  });
  it("keeps only a preview of a huge value, marks it, and caps the number of watches", async () => {
    await f.ui("/api/ui/watch/clear", {});
    await add("response", "$.body.big");
    f.up.setPetBody({ id: 7, big: "x".repeat(MAX_VALUE_CHARS + 500) });
    await runPet();
    const it = (await list()).find((x) => x.path === "$.body.big");
    expect(it.truncated).toBe(true); expect(String(it.value).length).toBeLessThan(300);
    await f.ui("/api/ui/watch/clear", {});
    for (let i = 0; i < MAX_ITEMS; i++) expect((await add("response", `$.body.k${i}`)).status).toBe(200);
    expect((await add("response", "$.body.one_too_many")).status).toBe(400);
  }, 60_000);
  it("says a response was too large to read instead of claiming the path is missing", async () => {
    await f.ui("/api/ui/watch/clear", {});
    await add("response", "$.body.name");
    f.up.setPetBody({ id: 7, name: "Rex" }); await runPet();
    f.up.setPetBody({ id: 7, name: "Rex", pad: "y".repeat(25_000) }); await runPet();
    const it = (await list()).find((x) => x.path === "$.body.name");
    expect(it).toMatchObject({ value: "Rex", note: "response too large to read, showing the last good value" });
  });
  it("the paths it stores round-trip through the core JSONPath", () => {
    const sample = { body: { lines: [{ sku: "A" }], "a-b": { c: 1 } } };
    expect(jsonPath(sample, "$.body.lines[0].sku")).toBe("A"); expect(jsonPath(sample, "$.body['a-b'].c")).toBe(1);
  });
});

describe("watching what is sent", () => {
  it("has no value until something runs, then takes it from the masked input", async () => {
    await f.ui("/api/ui/watch/clear", {});
    f.up.setPetBody({ id: 7, name: "Rex" });
    const made = await f.ui("/api/ui/watch/add", { collection: "petstore", endpoint: "pets.create", env: "dev", root: "request", path: "$.body.name" });
    expect(made.status).toBe(200); expect(made.json.value).toBeUndefined();
    expect((await f.ui("/api/ui/run", { collection: "petstore", endpoint: "pets.create", env: "dev", input: { body: { name: "Momo", password: "typed-here-1" } } })).status).toBe(200);
    expect((await list())[0]).toMatchObject({ root: "request", value: "Momo" });
  });
  it("never stores a known secret typed into an ordinary field", async () => {
    await f.ui("/api/ui/watch/clear", {});
    await f.ui("/api/ui/watch/add", { collection: "petstore", endpoint: "pets.create", env: "dev", root: "request", path: "$.body.note" });
    await f.ui("/api/ui/run", { collection: "petstore", endpoint: "pets.create", env: "dev", input: { body: { name: "x", note: TOKEN_VALUE } } });
    const [w] = await list();
    expect(w.note).toBe("hidden in the last run");
    expect(watchFiles().join()).not.toContain(TOKEN_VALUE);
  });
  it("takes the sent value from a run that was refused too", async () => {
    await f.ui("/api/ui/watch/clear", {});
    await f.ui("/api/ui/watch/add", { collection: "petstore", endpoint: "pets.get", env: "dev", root: "request", path: "$.path_params.petId" });
    await f.ui("/api/ui/run", { collection: "petstore", endpoint: "pets.get", env: "dev", input: { path_params: { petId: 999 } } });   // the fake shop answers 404
    expect((await list())[0]).toMatchObject({ value: 999, status: 404 });
  });
  it("knows a field the schema declares secret, at any depth and whatever its name", () => {
    const request = { body: { schema: { properties: { pin: { format: "password" }, a: { properties: { b: { writeOnly: true } } }, list: { items: { properties: { code: { format: "password" } } } }, plain: {} } } } };
    for (const p of ["$.body.pin", "$.body.a.b", "$.body.list[0].code"]) expect(declaredSecret(request, p), p).toBe(true);
    for (const p of ["$.body.plain", "$.body.a", "$.query.pin"]) expect(declaredSecret(request, p), p).toBe(false);
  });
});
