import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOCK_FILE } from "../src/core/sequence.js";
// @ts-expect-error plain page module without types
import { filterChips } from "../web/js/payload-days.js";
import { fixture, PASSWORD, type Fixture } from "./helpers.js";

describe("numbers of history entries", () => {
  let f: Fixture;
  beforeAll(async () => {
    f = await fixture();
    await f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PASSWORD } });
  }, 30_000);
  afterAll(async () => { await f.close(); });

  const at = { collection: "petstore", endpoint: "pets.create" };
  const run = async (name: string) => { expect((await f.ui("/api/ui/run", { ...at, env: "dev", input: { body: { name } } })).status).toBe(200); await new Promise((r) => setTimeout(r, 5)); };
  const shown = async () => (await f.ui("/api/ui/payloads?collection=petstore&endpoint=pets.create")).json;
  const numberOf = async (name: string) => (await shown()).history.find((h: any) => h.request.body.name === name)?.number as number | undefined;
  const save = async (name: string, over: object = {}) => (await f.ui("/api/ui/payload/save", { ...at, request: { body: { name } }, ...over })).json;
  const numbers = () => join(f.ws, "history", "petstore", "pets.create", "numbers.json");

  it("numbers what was sent, oldest first, and the same content keeps its number", async () => {
    await run("one"); await run("two");
    expect([await numberOf("one"), await numberOf("two")]).toEqual([1, 2]);
    await run("one");
    expect(await numberOf("one")).toBe(1);
    const index = (await f.ui("/api/ui/payload-index")).json["petstore/pets.create"];
    expect(index.filter((c: any) => c.kind === "history").map((c: any) => c.number).sort()).toEqual([1, 2]);
  });

  it("keeps the number when history is saved, and gives a copy of a saved payload a new one", async () => {
    const kept = await save("one");
    expect(kept.number).toBe(1);
    expect((await save("one")).number).toBe(3);   // the same content again is another payload
    const s = await shown();
    expect(s.history.map((h: any) => h.number)).toEqual([2]);   // one content, one chip
  });

  it("gives the entry a new number when its payload is changed, and the payload keeps its own", async () => {
    await run("kept");
    const n = (await numberOf("kept"))!;
    const made = await save("kept");
    expect(made.number).toBe(n);
    const after = await save("changed", { id: made.id, base_hash: made.hash });
    expect(after.number).toBe(n);
    expect(await numberOf("kept")).toBeGreaterThan(n);
  });

  it("lets a payload from elsewhere keep a number that history holds", async () => {
    const taken = (await numberOf("two"))!;
    const made = await save("from another machine");
    const file = join(f.ws, "payloads", "petstore", "pets.create", `${made.id}.yaml`);
    writeFileSync(file, readFileSync(file, "utf8").replace(/^number: \d+$/m, `number: ${taken}`));
    expect(await numberOf("two")).toBeGreaterThan(made.number);
    expect((await shown()).payloads.find((p: any) => p.id === made.id)).toMatchObject({ number: taken });
  });

  it("tells an AI nothing about a history number, and gives an AI's save no number from history", async () => {
    await run("secret-ish");
    const n = (await numberOf("secret-ish"))!;
    const got = await f.agent(`/api/agent/payload?number=${n}`);
    expect(got.status).not.toBe(200);
    expect(got.json.error).toContain(`No saved payload has the number #${n}`);
    expect(JSON.stringify(got.json)).not.toContain("secret-ish");
    const ai = (await f.agent("/api/agent/payload", { ...at, request: { body: { name: "secret-ish" } } })).json;
    expect(ai.number).toBeGreaterThan(n);
  });

  it("forgets the number of a deleted entry and does not give it out again", async () => {
    await run("gone");
    const s = await shown(), entry = s.history.find((h: any) => h.request.body.name === "gone");
    await f.ui("/api/ui/history/delete", { ...at, id: entry.id });
    expect(readFileSync(numbers(), "utf8")).not.toContain(entry.id);
    expect((await save("later")).number).toBeGreaterThan(entry.number);
  });

  it("never holds up a run for the lock, and numbers when it can", async () => {
    const lock = join(f.ws, LOCK_FILE);
    writeFileSync(lock, `${process.pid}\n${hostname()}\nsomeone\n`);
    const started = Date.now();
    await run("while-locked");
    expect(Date.now() - started).toBeLessThan(2000);
    rmSync(lock);
    expect(await numberOf("while-locked")).toBeGreaterThan(0);
    expect(existsSync(lock)).toBe(false);
  }, 30_000);

  it("finds #N and nothing else with that text", () => {
    const chips = [{ number: 3, name: "#3" }, { number: 30, name: "#30" }, { number: 7, name: "#7 has #3 in it" }];
    const find = (term: string) => filterChips(chips, { term, fold: (s: string) => s.toLowerCase(), endpointHit: () => false }).map((c: any) => c.number);
    expect(find("#3")).toEqual([3]);
    expect(find("3")).toEqual([3, 30, 7]);
  });
});
