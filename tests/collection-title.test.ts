import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, PASSWORD, type Fixture } from "./helpers.js";
import { loadWorkspace } from "../src/core/workspace.js";

let f: Fixture;
beforeAll(async () => { f = await fixture(); });
afterAll(async () => { await f.close(); });

const create = (body: object) => f.ui("/api/ui/collections/create", { environment: "dev", ...body });
const file = (name: string) => join(f.ws, "collections", name, "collection.yaml");
const meta = (name: string) => loadWorkspace(f.ws).collections.find((c) => c.meta.name === name)?.meta;

describe("collection title and id", () => {
  it("derives the folder from a free-text name and stores the title", async () => {
    const r = await create({ title: "Shop API v2" });
    expect(r.json.name).toBe("shop-api-v2");
    expect(existsSync(file("shop-api-v2"))).toBe(true);
    expect(meta("shop-api-v2")).toMatchObject({ name: "shop-api-v2", title: "Shop API v2" });
  });
  it("slugifies Vietnamese", async () => {
    expect((await create({ title: "Cửa hàng Đồ ăn" })).json.name).toBe("cua-hang-do-an");
  });
  it("lets the person type their own id", async () => {
    expect((await create({ title: "Billing (EU)", name: "billing" })).json.name).toBe("billing");
    expect(meta("billing")?.title).toBe("Billing (EU)");
  });
  it("omits the title when it equals the id", async () => {
    await create({ title: "plain", name: "plain" });
    expect(readFileSync(file("plain"), "utf8")).not.toContain("title:");
  });
  it("refuses an empty slug, an existing folder and a duplicate title", async () => {
    expect((await create({ title: "!!!" })).status).toBeGreaterThanOrEqual(400);
    expect((await create({ title: "Other", name: "billing" })).status).toBeGreaterThanOrEqual(400);
    expect((await create({ title: "shop api V2", name: "another" })).status).toBeGreaterThanOrEqual(400);
    expect(existsSync(file("another"))).toBe(false);
  });
  it("still loads and lists a collection that has no title", async () => {
    expect(meta("petstore")?.title).toBeUndefined();
    const list = (await f.ui("/api/ui/collections")).json.collections;
    expect(list.find((c: { name: string }) => c.name === "petstore")).toBeTruthy();
  });
});

describe("rename (title only)", () => {
  it("changes the label and nothing else: the folder, the login and the endpoints stay", async () => {
    // Log in first, so there is a stored credential keyed by the collection name.
    const login = await f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PASSWORD } });
    expect(login.json.ok).toBe(true);
    const status = async () => (await f.ui("/api/ui/collections")).json.collections.find((c: { name: string }) => c.name === "petstore");
    expect((await status()).profiles[0].status.dev).toBe("logged_in");
    const endpoints = (await status()).endpoints.length;

    const r = await f.ui("/api/ui/collections/update", { name: "petstore", patch: { title: "Pet Shop (staging data)" } });
    expect(r.status).toBe(200);
    const after = await status();
    expect(after.title).toBe("Pet Shop (staging data)");
    expect(after.name).toBe("petstore");
    expect(existsSync(file("petstore"))).toBe(true);
    expect(after.profiles[0].status.dev).toBe("logged_in");   // the credential is keyed by name, which did not move
    expect(after.endpoints.length).toBe(endpoints);
  });
  it("refuses a title another collection already has, and clears the title with an empty one", async () => {
    expect((await f.ui("/api/ui/collections/update", { name: "petstore", patch: { title: "Billing (eu)" } })).status).toBeGreaterThanOrEqual(400);
    await f.ui("/api/ui/collections/update", { name: "petstore", patch: { title: "" } });
    expect(readFileSync(file("petstore"), "utf8")).not.toContain("title:");
    expect(meta("petstore")?.name).toBe("petstore");
  });
});
