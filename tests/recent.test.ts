import { appendFileSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, PASSWORD, type Fixture } from "./helpers.js";
import { recentChanges } from "../src/core/recent.js";

let f: Fixture;
let start = "";
beforeAll(async () => {
  f = await fixture();
  // the sample files were just copied: date them back, so only what the tests do is recent
  const { readdirSync } = await import("node:fs");
  const old = new Date(Date.now() - 30 * 86_400_000);
  for (const n of readdirSync(f.ws, { recursive: true }) as string[]) utimesSync(join(f.ws, n), old, old);
  start = new Date().toISOString();
});
afterAll(async () => { await f.close(); });

const at = { collection: "petstore", endpoint: "pets.create" };
const changes = (o: { since?: string; limit?: number } = {}) => recentChanges(f.ws, o).changes;

describe("what changed lately", () => {
  it("says who saved and deleted a payload, by name, without its request, and puts nothing in the inbox", async () => {
    const inbox = async () => (await f.ui("/api/ui/inbox")).json;
    const before = JSON.stringify(await inbox());
    const made = (await f.ui("/api/ui/payload/save", { ...at, name: "Mine", request: { body: { name: "kept-out-of-the-list" } } })).json;
    expect(JSON.stringify(await inbox())).toBe(before);
    expect(changes({ since: start })).toEqual([expect.objectContaining({ ...at, kind: "payload", action: "added", by: "human", id: made.id, name: "#1 Mine" })]);
    expect(JSON.stringify(changes())).not.toContain("kept-out-of-the-list");

    await f.ui("/api/ui/payload/save", { ...at, id: made.id, base_hash: made.hash, name: "Mine, again", request: { body: { name: "x" } } });
    expect(changes({ since: start })).toEqual([expect.objectContaining({ action: "added", name: "#1 Mine, again" })]);
    await f.ui("/api/ui/payload/delete", { ...at, id: made.id });
    expect(JSON.stringify(await inbox())).toBe(before);
    expect(changes({ since: start })).toEqual([expect.objectContaining({ action: "deleted", by: "human" })]);
  });

  it("leaves out logins, tokens and runs", async () => {
    const since = new Date().toISOString();
    await f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PASSWORD } });
    await f.ui("/api/ui/run", { ...at, env: "dev", input: { body: { name: "typed" } } });
    expect(changes({ since })).toEqual([]);
  });

  it("never calls what the tool wrote itself an outside change", async () => {
    const since = new Date().toISOString();
    const ok = async (path: string, body: object) => { const r = await f.ui(path, body); expect(r.status, `${path} ${JSON.stringify(r.json)}`).toBe(200); return r.json; };
    await ok("/api/ui/collections/create", { name: "second" });
    await ok("/api/ui/collections/reorder", { names: ["second", "petstore"] });
    await ok("/api/ui/collections/update", { name: "petstore", title: "Pet shop", share_login: true });
    await ok("/api/ui/endpoint/create", { collection: "second", id: "auth.login", method: "POST", path: "/login", login: true });
    await ok("/api/ui/folder/create", { collection: "petstore", folder: "more" });
    expect(changes({ since }).filter((c) => c.by === "outside the tool")).toEqual([]);
    expect(changes({ since }).map((c) => `${c.kind} ${c.action}`)).toEqual(expect.arrayContaining(["collection added", "collection changed", "endpoint added", "folder added"]));
  });

  it("reads further back when runs have filled the log", async () => {
    const since = new Date().toISOString();
    await f.ui("/api/ui/payload/save", { ...at, name: "Before the runs", request: { body: { name: "x" } } });
    const line = JSON.stringify({ at: new Date().toISOString(), type: "run_executed", actor: "human", pad: "x".repeat(200) }) + "\n";
    appendFileSync(join(f.ws, "audit.log"), line.repeat(9000));   // about 2.5 MB
    const r = recentChanges(f.ws, { since });
    expect(r.complete).toBe(true);
    expect(r.changes).toEqual([expect.objectContaining({ name: "#2 Before the runs", by: "human" })]);
  });

  it("notices a file written without the tool, and honours since and the limit", async () => {
    const since = new Date().toISOString();
    const file = join(f.ws, "collections", "petstore", "endpoints", "pets.get.yaml");
    writeFileSync(file, readFileSync(file, "utf8") + "\n# touched by hand\n");
    utimesSync(file, new Date(Date.now() + 1000), new Date(Date.now() + 1000));
    expect(changes({ since })).toEqual([expect.objectContaining({ kind: "endpoint", endpoint: "pets.get", action: "changed", by: "outside the tool", file: "collections/petstore/endpoints/pets.get.yaml" })]);
    expect(changes({ since: new Date(Date.now() + 60_000).toISOString() })).toEqual([]);
    const all = recentChanges(f.ws, { since: start, limit: 1 });
    expect(all.changes).toHaveLength(1);
    expect(all.more).toBeGreaterThan(0);
    expect(() => recentChanges(f.ws, { since: "yesterday" })).toThrow(/since/);
  });
});
