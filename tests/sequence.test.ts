import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { duplicateNumbers, LOCK_FILE, numberPayloads, takeNumbers, withSequenceLock } from "../src/core/sequence.js";
import { fixture, PASSWORD, type Fixture } from "./helpers.js";

const run = promisify(execFile);
const empty = () => mkdtempSync(join(tmpdir(), "apistack-seq-"));
const file = (root: string, id: string, at: string, extra = "") => {
  const dir = join(root, "payloads", "shop", "orders.create");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.yaml`), `schema_version: 1\nid: ${id}\n${extra}saved_by: human\ncreated_at: ${at}\nupdated_at: ${at}\nrequest:\n  body:\n    number: 999\n`);
  return join(dir, `${id}.yaml`);
};

describe("the number allocator", () => {
  it("never gives two processes the same number", async () => {
    const root = empty();
    const code = `const { takeNumbers } = await import(${JSON.stringify(pathToFileURL(join(process.cwd(), "src/core/sequence.ts")).href)}); const out = []; for (let i = 0; i < 40; i++) out.push(...takeNumbers(${JSON.stringify(root)})); console.log(JSON.stringify(out));`;
    const script = join(root, "take.mts");
    writeFileSync(script, code);
    const tsx = join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs");
    const got = await Promise.all([1, 2, 3].map(async () => JSON.parse((await run(process.execPath, [tsx, script])).stdout) as number[]));
    const all = got.flat();
    expect(new Set(all).size).toBe(120);
    expect(Math.max(...all)).toBe(120);
  }, 60_000);

  it("waits for a live lock and then says why, and breaks a dead one", () => {
    const root = empty();
    writeFileSync(join(root, LOCK_FILE), `${process.pid}\n${hostname()}\nsomeone\n`);
    expect(() => withSequenceLock(root, () => 1, 100)).toThrow(/Another apistack process/);
    writeFileSync(join(root, LOCK_FILE), `999999999\n${hostname()}\ngone\n`);
    expect(takeNumbers(root)).toEqual([1]);
    expect(existsSync(join(root, LOCK_FILE))).toBe(false);
  });

  it("numbers old files oldest first, the same on any machine, adding one line and keeping their time", () => {
    const root = empty();
    const newer = file(root, "a-newer", "2026-02-02T00:00:00.000Z");
    const older = file(root, "b-older", "2026-01-01T00:00:00.000Z", "name: Old one\n");
    const copy = empty();
    cpSync(root, copy, { recursive: true });
    const before = readFileSync(older, "utf8"), time = statSync(older).mtimeMs;
    expect(numberPayloads(root)).toBe(2);
    expect(readFileSync(older, "utf8")).toBe(before.replace("id: b-older\n", "id: b-older\nnumber: 1\n"));
    expect(Math.abs(statSync(older).mtimeMs - time)).toBeLessThan(2);
    expect(readFileSync(newer, "utf8")).toContain("\nnumber: 2\n");
    numberPayloads(copy);
    expect(readFileSync(join(copy, "payloads", "shop", "orders.create", "b-older.yaml"), "utf8")).toContain("\nnumber: 1\n");
    expect(numberPayloads(root)).toBe(0);
    expect(takeNumbers(root)).toEqual([3]);   // `number: 999` inside a request is not a number of ours
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain(".apistack-seq\n");
  });
});

describe("payload numbers", () => {
  let f: Fixture;
  beforeAll(async () => { f = await fixture(); }, 30_000);
  afterAll(async () => { await f.close(); });
  const at = { collection: "petstore", endpoint: "pets.create" };
  const save = async (over: object = {}) => (await f.ui("/api/ui/payload/save", { ...at, request: { body: { name: "x" } }, ...over })).json;
  const list = async () => (await f.ui("/api/ui/payloads?collection=petstore&endpoint=pets.create")).json.payloads as any[];
  const path = (id: string) => join(f.ws, "payloads", "petstore", "pets.create", `${id}.yaml`);

  it("numbers every save, needs no name, keeps the number through edits and never reuses it", async () => {
    const a = await save(), b = await save({ name: "Named" });
    expect([a.number, b.number]).toEqual([1, 2]);
    const mine = (await list()).find((p) => p.id === a.id);
    expect(mine.name).toBeUndefined();
    expect((await save({ id: a.id, base_hash: mine.hash, number: 77 })).number).toBe(1);
    await f.ui("/api/ui/payload/delete", { ...at, id: b.id });
    rmSync(join(f.ws, ".trash"), { recursive: true, force: true });   // gone for good: only the counter remembers #2
    expect((await save()).number).toBe(3);
  });

  it("lets an AI read by number, not choose one", async () => {
    const made = (await f.agent("/api/agent/payload", { ...at, number: 500, request: { body: { name: "ai" } } })).json;
    expect(made.number).toBe(4);
    const got = (await f.agent(`/api/agent/payload?number=4`)).json;
    expect([got.id, got.collection, got.endpoint]).toEqual([made.id, "petstore", "pets.create"]);
  });

  it("finds two payloads with one number and renumbers the newer", async () => {
    const [a, b] = [await save(), await save()];
    writeFileSync(path(b.id), readFileSync(path(b.id), "utf8").replace(/^number: \d+$/m, `number: ${a.number}`));
    expect([...duplicateNumbers(f.ws).keys()]).toEqual([a.number]);
    expect((await list()).filter((p) => p.duplicate).map((p) => p.id)).toEqual([b.id]);
    expect((await f.agent(`/api/agent/payload?number=${a.number}`)).json.error).toContain("held by 2 payloads");
    const done = (await f.ui("/api/ui/payload/renumber", { ...at, id: b.id })).json;
    expect(done.number).toBeGreaterThan(b.number);
    expect(duplicateNumbers(f.ws).size).toBe(0);
  });

  it("leaves the first-run notice about history to the first run", async () => {
    const fresh = await fixture();
    try {
      rmSync(join(fresh.ws, ".gitignore"), { force: true });   // the sample already lists history/
      await fresh.ui("/api/ui/payload/save", { ...at, request: { body: { name: "x" } } });
      await fresh.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PASSWORD } });
      await fresh.ui("/api/ui/run", { ...at, env: "dev", input: { body: { name: "x" } } });
      expect((await fresh.agent("/api/agent/inbox")).json.map((x: any) => x.type)).toContain("history.started");
    } finally { await fresh.close(); }
  }, 30_000);

  it("numbers a file written by hand without filling the change log", async () => {
    writeFileSync(path("by-hand"), "schema_version: 1\nid: by-hand\nsaved_by: ai\ncreated_at: 2026-01-01T00:00:00.000Z\nupdated_at: 2026-01-01T00:00:00.000Z\nrequest: {}\n");
    expect((await list()).find((p) => p.id === "by-hand").number).toBeGreaterThan(0);
    const changes = (await f.ui("/api/agent/recent")).json.changes.filter((c: any) => c.id === "by-hand");
    expect(changes.length).toBeLessThanOrEqual(1);
  });
});
