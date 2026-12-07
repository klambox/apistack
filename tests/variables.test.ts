import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, type Fixture } from "./helpers.js";
import { cleanVariable, MAX_TEXT, MAX_VARIABLES, valueOf } from "../src/core/variables.js";

let f: Fixture;
beforeAll(async () => { f = await fixture(); });
afterAll(async () => { await f.close(); });
const save = (v: Record<string, unknown>, replace_id?: string) => f.ui("/api/ui/variable/save", { ...v, ...(replace_id ? { replace_id } : {}) });
const list = async () => (await f.ui("/api/ui/variables")).json as any[];

describe("validation", () => {
  it("accepts good names and refuses bad ones", () => {
    for (const n of ["orderId", "_x", "a.b-c", "A1"]) expect(() => cleanVariable({ name: n, kind: "text", value: "v" }), n).not.toThrow();
    for (const n of ["", "1a", "a b", "a/b", "x".repeat(61), "é"]) expect(() => cleanVariable({ name: n, kind: "text", value: "v" }), n).toThrow();
  });
  it("checks each static type's value, and the environment of a scoped one", () => {
    expect(cleanVariable({ name: "n", kind: "number", value: "42" }).value).toBe(42);
    expect(() => cleanVariable({ name: "n", kind: "number", value: "abc" })).toThrow();
    expect(() => cleanVariable({ name: "n", kind: "number", value: "" })).toThrow();
    expect(cleanVariable({ name: "b", kind: "boolean", value: false }).value).toBe(false);
    expect(() => cleanVariable({ name: "b", kind: "boolean", value: "true" })).toThrow();
    expect(() => cleanVariable({ name: "t", kind: "text", value: "x".repeat(MAX_TEXT + 1) })).toThrow();
    expect(() => cleanVariable({ name: "e", scope: "env", kind: "text", value: "v" })).toThrow();
    expect(() => cleanVariable({ name: "e", scope: "env", env: "../x", kind: "text", value: "v" })).toThrow();
    expect(() => cleanVariable({ name: "e", kind: "wat", value: "v" })).toThrow();
  });
  it("clamps generator settings and drops keys a type does not use", () => {
    expect(cleanVariable({ name: "s", kind: "random_string", options: { length: 9999, charset: "evil", junk: 1 } }).options).toEqual({ length: 128, charset: "alnum" });
    expect(cleanVariable({ name: "n", kind: "random_number", options: { min: 10, max: 3 } }).options).toEqual({ min: 3, max: 10 });
    expect(cleanVariable({ name: "g", kind: "guid", options: { format: "weird" } }).options).toEqual({ format: "lower" });
    expect(cleanVariable({ name: "t", kind: "timestamp", options: { format: "unix", offset_seconds: 60 } }).options).toEqual({ format: "unix", offset_seconds: 60 });
    expect(cleanVariable({ name: "x", kind: "text", value: "v", options: { length: 3 } }).options).toBeUndefined();
  });
});

describe("generators", () => {
  it("make values of the right shape", () => {
    const g = (o: any) => valueOf(cleanVariable({ name: "g", kind: "guid", options: o }));
    expect(g({})).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(g({ format: "upper" })).toMatch(/^[0-9A-F-]{36}$/); expect(g({ format: "nodash" })).toMatch(/^[0-9a-f]{32}$/);
    const s = valueOf(cleanVariable({ name: "s", kind: "random_string", options: { length: 24, charset: "hex" } })) as string;
    expect(s).toMatch(/^[0-9a-f]{24}$/);
    for (let i = 0; i < 50; i++) { const n = valueOf(cleanVariable({ name: "n", kind: "random_number", options: { min: 5, max: 7 } })) as number; expect([5, 6, 7]).toContain(n); }
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(valueOf(cleanVariable({ name: "t", kind: "timestamp", options: { offset_seconds: 3600 } }), now)).toBe("2026-01-01T01:00:00.000Z");
    expect(valueOf(cleanVariable({ name: "t", kind: "timestamp", options: { format: "unix" } }), now)).toBe(Math.floor(now / 1000));
    expect(valueOf(cleanVariable({ name: "t", kind: "timestamp", options: { format: "unix_ms", offset_seconds: -1 } }), now)).toBe(now - 1000);
    expect(g({})).not.toBe(g({}));
  });
});

describe("the variables file", () => {
  it("is empty at first, then saves, replaces, renames and removes", async () => {
    expect(await list()).toEqual([]);
    const a = await save({ name: "orderId", scope: "global", kind: "number", value: 1042 });
    expect(a.status).toBe(200); expect(a.json).toMatchObject({ name: "orderId", scope: "global", kind: "number", value: 1042 });
    await save({ name: "orderId", scope: "env", env: "dev", kind: "number", value: 7 });
    expect(await list()).toHaveLength(2);
    // same scope and name replaces the value
    await save({ name: "orderId", scope: "global", kind: "number", value: 1043 });
    expect((await list()).find((v) => v.scope === "global").value).toBe(1043);
    // an edit that renames
    const ren = await save({ name: "orderNo", scope: "global", kind: "number", value: 1043 }, a.json.id);
    expect(ren.status).toBe(200); expect((await list()).map((v) => v.name).sort()).toEqual(["orderId", "orderNo"]);
    // a rename onto an existing name is refused
    expect((await save({ name: "orderId", scope: "env", env: "dev", kind: "number", value: 1 }, ren.json.id)).status).toBe(400);
    expect((await f.ui("/api/ui/variable/remove", { id: ren.json.id })).json.removed).toBe(true);
    expect((await f.ui("/api/ui/variable/remove", { id: ren.json.id })).json.removed).toBe(false);
  });
  it("refuses bad input with a readable message", async () => {
    const r = await save({ name: "bad name", kind: "text", value: "x" });
    expect(r.status).toBe(400); expect(r.json.error).toMatch(/name/i);
  });
  it("makes a fresh value for a dynamic one on request", async () => {
    const v = await save({ name: "key", kind: "guid", options: { format: "nodash" } });
    const a = (await f.ui("/api/ui/variable/generate", { id: v.json.id })).json.value, b = (await f.ui("/api/ui/variable/generate", { id: v.json.id })).json.value;
    expect(a).toMatch(/^[0-9a-f]{32}$/); expect(a).not.toBe(b);
    expect((await f.ui("/api/ui/variable/generate", { id: "nope" })).status).toBe(404);
  });
  it("needs the UI token for every write", async () => {
    for (const path of ["/api/ui/variable/save", "/api/ui/variable/remove", "/api/ui/variable/generate"]) expect((await f.agent(path, { name: "x", kind: "text", value: "y" })).status, path).toBe(401);
    expect((await f.agent("/api/ui/variables")).status).toBe(401);
  });
  it("caps the number of variables", async () => {
    for (let i = (await list()).length; i < MAX_VARIABLES; i++) expect((await save({ name: `v${i}`, kind: "text", value: "x" })).status).toBe(200);
    expect((await save({ name: "one_too_many", kind: "text", value: "x" })).status).toBe(400);
  }, 60_000);
});

describe("the agent", () => {
  it("can read, filtered by environment, with a fresh sample for a dynamic one, and cannot change anything", async () => {
    for (const v of await list()) await f.ui("/api/ui/variable/remove", { id: v.id });
    await save({ name: "orderId", scope: "env", env: "dev", kind: "number", value: 7 });
    await save({ name: "orderId", scope: "env", env: "production", kind: "number", value: 99 });
    await save({ name: "base", kind: "text", value: "https://x.test" });
    await save({ name: "key", kind: "guid" });
    const dev = (await f.agent("/api/agent/variables?env=dev")).json as any[];
    expect(dev.map((v) => `${v.scope}:${v.name}`).sort()).toEqual(["env:orderId", "global:base", "global:key"]);
    expect(dev.find((v) => v.name === "orderId").value).toBe(7);
    const k1 = dev.find((v) => v.name === "key"); expect(k1).toMatchObject({ dynamic: true, kind: "guid" });
    expect(((await f.agent("/api/agent/variables?env=dev")).json as any[]).find((v) => v.name === "key").value).not.toBe(k1.value);
    expect(((await f.agent("/api/agent/variables")).json as any[]).length).toBe(4);
    for (const p of ["/api/agent/variables/save", "/api/agent/variable"]) expect([404, 405]).toContain((await f.agent(p, { name: "x", kind: "text", value: "y" })).status);
    expect((await f.agent("/api/agent/variables", { name: "x", kind: "text", value: "y" })).status).toBe(405);
  });
});
