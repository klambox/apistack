import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, type Fixture } from "./helpers.js";
import { normalizeRequest as serverRule } from "../src/core/history.js";
// @ts-expect-error plain page module without types
import { findMatch, normalizeRequest as pageRule } from "../web/js/payload-match.js";

describe("the example of an endpoint", () => {
  let f: Fixture;
  beforeAll(async () => { f = await fixture(); }, 30_000);
  afterAll(async () => { await f.close(); });

  const at = { collection: "petstore", endpoint: "pets.create" };
  const file = (endpoint: string) => join(f.ws, "collections", "petstore", "endpoints", `${endpoint}.yaml`);
  const save = async (name: string, body: object, over: object = {}) => (await f.ui("/api/ui/payload/save", { ...at, name, request: { body }, ...over })).json;
  const mark = (id: string, on = true) => f.ui("/api/ui/payload/example", { ...at, id, on });
  const listed = async () => (await f.ui("/api/ui/payloads?collection=petstore&endpoint=pets.create")).json.payloads as any[];
  const seen = async (who: "ui" | "agent", endpoint = "pets.create") =>
    (await f[who](`/api/${who === "ui" ? "ui" : "agent"}/endpoint?collection=petstore&id=${endpoint}`)).json;

  it("is one payload at a time, shown to the AI with secrets blanked and to the person as written", async () => {
    const a = await save("Small", { name: "rex" });
    const b = await save("With secret", { name: "tom", password: "open-sesame" });
    await mark(a.id);
    await mark(b.id);
    expect((await listed()).filter((p) => p.example).map((p) => p.id)).toEqual([b.id]);
    const agent = await seen("agent");
    expect(agent.endpoint.examples).toEqual([{ body: { name: "tom", password: "[redacted]" } }]);
    expect(JSON.stringify(agent)).not.toContain("open-sesame");
    const ui = await seen("ui");
    expect(ui.endpoint.examples).toEqual([{ body: { name: "tom", password: "open-sesame" } }]);
    expect(ui.example_payload).toEqual({ id: b.id, name: `#${b.number} With secret` });
    expect(ui.raw.examples).toBeUndefined();   // what the file says is not touched
    await mark(b.id, false);
    expect((await seen("agent")).endpoint.examples).toBeUndefined();
  });

  it("stays the example when it is edited, and an AI cannot set the mark", async () => {
    const p = await save("Kept", { name: "a" });
    await mark(p.id);
    const before = (await listed()).find((x) => x.id === p.id);
    const edited = await save("Kept", { name: "b" }, { id: p.id, base_hash: before.hash });
    expect(edited.id).toBe(p.id);
    expect((await listed()).find((x) => x.id === p.id).example).toBe(true);
    expect((await f.agent("/api/agent/payload", { ...at, name: "Sneaky", example: true, request: { body: { name: "s" } } })).status).toBe(200);
    expect((await listed()).find((x) => x.name === "Sneaky")).toMatchObject({ saved_by: "ai" });
    expect((await listed()).filter((x) => x.example).map((x) => x.id)).toEqual([p.id]);
    expect((await f.agent("/api/ui/payload/example", { ...at, id: p.id })).status).toBe(401);
  });

  it("moves examples out of endpoint files, keeping the rest of the file, and leaves what it cannot move", async () => {
    const original = readFileSync(file("pets.list"), "utf8");
    writeFileSync(file("pets.list"), `${original}# above the block\nexamples:\n  - query: { limit: 1 }\n  - query: { limit: 2 }\n\n# after the block\nnotes: kept\n`);
    appendFileSync(file("pets.get"), "examples:\n  - id: 7\n");
    appendFileSync(file("auth.login"), "examples:\n  - body: { username: \"<user>\" }\n");
    const count = (await f.ui("/api/ui/examples/move", { dry_run: true })).json;
    expect([count.endpoints, count.examples, count.skipped.map((s: any) => s.endpoint)]).toEqual([1, 2, ["pets.get"]]);
    expect(readFileSync(file("pets.list"), "utf8")).toContain("examples:");

    const done = (await f.ui("/api/ui/examples/move", {})).json;
    expect([done.endpoints, done.examples]).toEqual([1, 2]);
    const list = readFileSync(file("pets.list"), "utf8");
    expect(list).toBe(`${original}# above the block\n\n# after the block\nnotes: kept\n`);
    expect(readFileSync(file("pets.get"), "utf8")).toContain("examples:");
    expect(readFileSync(file("auth.login"), "utf8")).toContain("examples:");
    expect(readdirSync(join(f.ws, "payloads", "petstore", "pets.list"))).toHaveLength(2);
    expect((await seen("agent", "pets.list")).endpoint.examples).toEqual([{ query: { limit: 1 } }]);
  });

  it("moves a file's examples by itself when payloads are read, once, and leaves a real-looking password where it is", async () => {
    const before = readFileSync(file("pets.delete"), "utf8");
    const examples = "examples:\n  - id: 1\n";   // not a request: it stays
    appendFileSync(file("pets.delete"), examples);
    const list = (endpoint: string) => f.ui(`/api/ui/payloads?collection=petstore&endpoint=${endpoint}`).then((r) => r.json);
    expect((await list("pets.delete")).examples).toHaveLength(1);
    expect(readFileSync(file("pets.delete"), "utf8")).toBe(before + examples);

    writeFileSync(file("pets.delete"), `${before}examples:\n  - path_params: { petId: "7" }\n  - path_params: { petId: "8" }\n`);
    const moved = await list("pets.delete");
    expect(moved.examples).toHaveLength(0);
    expect(moved.payloads.map((p: any) => [p.request.path_params.petId, !!p.example, p.number > 0]).sort()).toEqual([["7", true, true], ["8", false, true]]);
    expect(readFileSync(file("pets.delete"), "utf8")).toBe(before);
    const changes = (await f.ui("/api/agent/recent")).json.changes;
    expect(changes.filter((c: any) => c.endpoint === "pets.delete" && c.kind === "payload").every((c: any) => c.by === "apistack")).toBe(true);

    // the same examples written again (a file restored by git, or an agent repeating itself) make no second copy
    writeFileSync(file("pets.delete"), `${before}examples:\n  - path_params: { petId: "7" }\n`);
    expect((await list("pets.delete")).payloads).toHaveLength(2);
    expect(readFileSync(file("pets.delete"), "utf8")).toBe(before);

    const secret = `${before}examples:\n  - path_params: { petId: "9" }\n    body: { password: hunter2 }\n`;
    writeFileSync(file("pets.delete"), secret);
    expect((await list("pets.delete")).examples).toHaveLength(1);
    expect(readFileSync(file("pets.delete"), "utf8")).toBe(secret);
    writeFileSync(file("pets.delete"), before);
  });

  it("says which payload already holds a request and which is the example, for Save as in API Docs", async () => {
    const match = (body: object) => f.ui("/api/ui/payload/match", { ...at, request: { body } }).then((r) => r.json);
    const p = await save("Matched", { name: "match-me" });
    await mark(p.id);
    expect(await match({ name: "match-me" })).toEqual({ saved: { id: p.id, number: p.number }, example: { id: p.id, number: p.number } });
    expect(await match({ name: "nobody has this" })).toEqual({ example: { id: p.id, number: p.number } });
    expect((await f.agent("/api/ui/payload/match", { ...at, request: {} })).status).toBe(401);
  });

  it("keeps examples that stay in a file when the endpoint is edited on the page, which no longer has a box for them", async () => {
    const before = readFileSync(file("pets.get"), "utf8");
    const examples = "examples:\n  - id: 7\n";
    writeFileSync(file("pets.get"), before.replace(/examples:[\s\S]*$/, "") + examples);
    const src = (await f.ui("/api/ui/endpoint?collection=petstore&id=pets.get")).json;
    expect((await f.ui("/api/ui/endpoint/patch", { collection: "petstore", id: "pets.get", base_hash: src.hash, patch: { summary: "Changed" } })).status).toBe(200);
    expect(readFileSync(file("pets.get"), "utf8")).toContain("examples:\n  - id: 7");
  });

  it("names the request on screen by the server's own idea of equal content, without touching endpoint files", async () => {
    const form = [{}, { query: { a: "", b: 1 }, headers: {} }, { body: { n: 5, s: "", o: { z: 1, a: 2 } }, path_params: { id: 7 } }, { body: null }, { body: [2, 1], query: {} }];
    for (const request of form) for (const isForm of [false, true]) expect(pageRule(request, isForm)).toEqual(serverRule(request, isForm));

    const p = await save("Named", { name: "who-am-i" });
    const before = readFileSync(file("pets.delete"), "utf8");
    writeFileSync(file("pets.delete"), `${before}examples:\n  - path_params: { petId: "3" }\n`);
    await f.ui("/api/ui/payload/marks?collection=petstore&endpoint=pets.delete");
    expect(readFileSync(file("pets.delete"), "utf8")).toContain("examples:");
    writeFileSync(file("pets.delete"), before);

    const marks = () => f.ui("/api/ui/payload/marks?collection=petstore&endpoint=pets.create").then((r) => r.json);
    const found = async () => findMatch(await marks(), { headers: {}, body: { name: "who-am-i" } }, false);
    await mark(p.id, false);
    expect(await found()).toEqual({ type: "user defined", id: p.id, number: p.number });
    await mark(p.id);
    expect(await found()).toEqual({ type: "example", id: p.id, number: p.number });
    expect(findMatch(await marks(), { body: { name: "nobody" } }, false)).toBeNull();
    expect((await marks()).history).toBeUndefined();   // history is not sent: it can be large
    expect((await f.agent("/api/ui/payload/marks?collection=petstore&endpoint=pets.create")).status).toBe(401);
  });

  it("refuses a login endpoint", async () => {
    const r = await f.ui("/api/ui/payload/example", { collection: "petstore", endpoint: "auth.login", id: "anything" });
    expect(r.status).not.toBe(200);
    expect(r.json.error).toContain("login");
  });
});
