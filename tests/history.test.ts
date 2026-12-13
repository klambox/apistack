import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renameCollection } from "../src/core/collection-admin.js";
import { ensureGitignore, MAX_ENTRIES, normalizeRequest, prune, readHistory, recordResponse, recordRun, requestId, type Run } from "../src/core/history.js";
import { startServer } from "../src/server/index.js";
import { cleanUp } from "../src/core/payloads.js";
import { fixture, PASSWORD, type Fixture } from "./helpers.js";

describe("run history", () => {
  let f: Fixture;
  beforeAll(async () => {
    f = await fixture();
    await f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PASSWORD } });
  }, 30_000);
  afterAll(async () => { await f.close(); });

  const at = { collection: "petstore", endpoint: "pets.create" };
  const run = async (body: object) => expect((await f.ui("/api/ui/run", { ...at, env: "dev", input: { body } })).status).toBe(200);
  const shown = async () => (await f.ui("/api/ui/payloads?collection=petstore&endpoint=pets.create")).json;
  const save = async (name: string, body: object, over: object = {}) => (await f.ui("/api/ui/payload/save", { ...at, name, request: { body }, ...over })).json;
  const chipFor = (s: any, name: string) => s.history.filter((h: any) => h.request.body.name === name);
  const dir = () => join(f.ws, "history", "petstore", "pets.create");
  const gap = () => new Promise((r) => setTimeout(r, 5));   // two runs never share a millisecond here

  it("never records a login, and starts .gitignore without losing what was there", async () => {
    expect(existsSync(join(f.ws, "history"))).toBe(false);
    writeFileSync(join(f.ws, ".gitignore"), "mine.txt");
    await run({ name: "first" });
    const lines = readFileSync(join(f.ws, ".gitignore"), "utf8").split("\n");
    expect(lines).toContain("mine.txt");
    expect(lines).toContain("history/");
    expect(lines).toContain(".trash/*/history/");
    expect(ensureGitignore(f.ws)).toBe(false);
    expect(readdirSync(join(f.ws, "history", "petstore"))).toEqual(["pets.create"]);
  });

  it("a saved payload carries the runs of its content: no history chip beside it, however often it runs", async () => {
    const p = await save("Saved", { name: "rex" });
    expect((await shown()).payloads.find((x: any) => x.id === p.id).last_run).toBeUndefined();
    await run({ name: "rex" });
    let s = await shown();
    const first = s.payloads.find((x: any) => x.id === p.id).last_run;
    expect(first).toMatchObject({ status: 201, env: "dev", actor: "human" });
    expect(chipFor(s, "rex")).toHaveLength(0);
    await gap(); await run({ name: "rex" });
    s = await shown();
    const second = s.payloads.find((x: any) => x.id === p.id).last_run;
    expect(second.at > first.at).toBe(true);
    expect(chipFor(s, "rex")).toHaveLength(0);
    expect(s.payloads.find((x: any) => x.id === p.id).recent.map((r: any) => r.at)).toEqual([second.at, first.at]);
    await gap(); await run({ name: "rex" });
    s = await shown();
    expect(s.payloads.find((x: any) => x.id === p.id).uses).toHaveLength(3);

    // edited, then run: the saved one is untouched and the new content has its own chip
    await gap(); await run({ name: "rex2" });
    s = await shown();
    expect(chipFor(s, "rex2")).toHaveLength(1);
    expect(s.payloads.find((x: any) => x.id === p.id).request.body.name).toBe("rex");

    // saved over: the new content has not run, the old content is all history
    const now = s.payloads.find((x: any) => x.id === p.id);
    await save("Saved", { name: "new-content" }, { id: p.id, base_hash: now.hash });
    s = await shown();
    expect(s.payloads.find((x: any) => x.id === p.id).last_run).toBeUndefined();
    expect(chipFor(s, "rex")[0].last_run.at > second.at).toBe(true);
  });

  it("a draft that was never saved is one chip with its latest run, and a deleted payload leaves its chip", async () => {
    await run({ name: "draft" }); await gap(); await run({ name: "draft" });
    expect(chipFor(await shown(), "draft").map((h: any) => h.runs)).toEqual([2]);
    const p = await save("Short lived", { name: "bye" });
    await run({ name: "bye" });
    expect(chipFor(await shown(), "bye")).toHaveLength(0);
    await f.ui("/api/ui/payload/delete", { ...at, id: p.id });
    expect(chipFor(await shown(), "bye")).toHaveLength(1);
  });

  it("keeps what was typed, gives it back to Last run, and never to an AI client; delete removes it for good", async () => {
    await run({ name: "secretive", password: "typed-by-hand" });
    const [h] = chipFor(await shown(), "secretive");
    expect(h.request.body.password).toBe("typed-by-hand");
    const last = (await f.ui("/api/ui/last-run?collection=petstore&id=pets.create&env=dev")).json;
    expect(last.input.body.password).toBe("typed-by-hand");
    for (const n of readdirSync(join(f.ws, "runs"))) expect(readFileSync(join(f.ws, "runs", n), "utf8")).not.toContain("typed-by-hand");
    for (const path of ["/api/agent/payloads?collection=petstore&endpoint=pets.create", `/api/agent/payload?collection=petstore&endpoint=pets.create&id=${h.id}`]) {
      expect(JSON.stringify((await f.agent(path)).json)).not.toContain("typed-by-hand");
    }
    expect((await f.ui("/api/ui/history/delete", { ...at, id: h.id })).json.removed_runs).toBe(1);
    expect(existsSync(join(dir(), `${h.id}.json`))).toBe(false);
    expect(readFileSync(join(dir(), "runs.jsonl"), "utf8")).not.toContain(h.id);
    expect((await f.ui("/api/ui/history/delete", { ...at, id: "../../x" })).status).toBe(500);
  });

  it("keeps the masked answer of the latest run beside the request, and drops it with the entry", async () => {
    const answer = async (id: string) => (await f.ui(`/api/ui/history/response?collection=petstore&endpoint=pets.create&id=${id}`)).json.response;
    await run({ name: "answered" });
    const [h] = chipFor(await shown(), "answered");
    expect(await answer(h.id)).toMatchObject({ status: 201, env: "dev", body: { id: 7 } });
    expect(readFileSync(join(dir(), `${h.id}.response.json`), "utf8")).not.toContain("headers");
    await gap(); await run({ name: "answered" });   // pruning happens on every run: the answer must live through it
    expect(await answer(h.id)).not.toBeNull();
    expect((await f.agent(`/api/ui/history/response?collection=petstore&endpoint=pets.create&id=${h.id}`)).status).toBe(401);
    await f.ui("/api/ui/history/delete", { ...at, id: h.id });
    expect(existsSync(join(dir(), `${h.id}.response.json`))).toBe(false);
    const old = recordRun(f.ws, "petstore", "pets.create", { body: { name: "aged" } }, { at: "2020-01-01T00:00:00.000Z", status: 201, env: "dev", actor: "human" }, 0)!;
    recordResponse(f.ws, "petstore", "pets.create", old, { at: "2020-01-01T00:00:00.000Z", env: "dev", status: 201, ms: 1, body: {}, truncated: false });
    prune(dir(), 90);
    expect(existsSync(join(dir(), `${old}.response.json`))).toBe(false);
  });

  it("never keeps a secret an answer brought back", async () => {
    expect((await f.ui("/api/ui/run", { collection: "petstore", endpoint: "pets.list", env: "dev", input: { query: { limit: 1 } } })).status).toBe(200);
    const d = join(f.ws, "history", "petstore", "pets.list");
    const kept = readdirSync(d).filter((n) => n.endsWith(".response.json")).map((n) => readFileSync(join(d, n), "utf8")).join();
    expect(kept).toContain("Rex");
    expect(kept).not.toContain("leak-me-999");
    rmSync(d, { recursive: true, force: true });   // the pruning test below counts what is under this endpoint
  });

  it("records an approved agent run, and a request that got no answer", async () => {
    const r = (await f.agent("/api/agent/run", { ...at, env: "dev", input: { body: { name: "by-agent" } } })).json;
    expect(r.status).toBe("pending_approval");
    expect(chipFor(await shown(), "by-agent")).toHaveLength(0);
    await f.ui("/api/ui/approvals/approve", { id: r.approval_id });
    expect(chipFor(await shown(), "by-agent")[0].last_run.approval_id).toBe(r.approval_id);
    await run({ name: "unreachable" });
    const [before] = chipFor(await shown(), "unreachable");
    expect(existsSync(join(dir(), `${before.id}.response.json`))).toBe(true);
    await f.up.close();
    expect((await f.ui("/api/ui/run", { ...at, env: "dev", input: { body: { name: "unreachable" } } })).status).toBe(500);
    expect(chipFor(await shown(), "unreachable")[0].last_run.status).toBe(0);
    expect(existsSync(join(dir(), `${before.id}.response.json`))).toBe(false);   // an older answer must not pass for the latest
  });

  it("drops what has aged out and what is over the cap, and can be told to keep everything", async () => {
    const root = f.ws, ep = "pets.list";
    const old: Run = { at: "2020-01-01T00:00:00.000Z", status: 200, env: "dev", actor: "human" };
    const add = (n: number, when: string, keep: number) => recordRun(root, "petstore", ep, { query: { n } }, { ...old, at: when }, keep);
    add(1, old.at, 0); add(2, new Date().toISOString(), 0);
    expect(readHistory(root, "petstore", ep, 0)).toHaveLength(2);
    expect(readHistory(root, "petstore", ep, 90)).toHaveLength(1);
    add(3, new Date().toISOString(), 90);
    expect(readdirSync(join(root, "history", "petstore", ep)).filter((n) => n.endsWith(".json"))).toHaveLength(2);
    for (let i = 10; i < 10 + MAX_ENTRIES + 5; i++) add(i, new Date().toISOString(), 0);
    expect(readHistory(root, "petstore", ep, 0)).toHaveLength(MAX_ENTRIES);
    expect(recordRun(root, "petstore", ep, { body: "x".repeat(300_000) }, { ...old, at: new Date().toISOString() }, 0)).toBeUndefined();
    expect((await f.ui("/api/ui/history-keep", { days: 30 })).status).toBe(200);
    expect(readFileSync(join(root, "apistack.yaml"), "utf8")).toContain("keep_days: 30");
    expect((await f.ui("/api/ui/settings")).json.history_keep_days).toBe(30);
    expect((await f.ui("/api/ui/history-keep", { days: -1 })).status).toBe(500);
  }, 30_000);

  it("cleans up every endpoint when the server starts, also one that never runs again", async () => {
    recordRun(f.ws, "petstore", "pets.get", { query: { n: 1 } }, { at: "2020-01-01T00:00:00.000Z", status: 200, env: "dev", actor: "human" }, 0);
    const srv = await startServer({ workspace: f.ws, secrets: f.secrets });
    await srv.close();
    expect(readdirSync(join(f.ws, "history", "petstore", "pets.get"))).toEqual(["runs.jsonl"]);
    expect(readFileSync(join(f.ws, "history", "petstore", "pets.get", "runs.jsonl"), "utf8")).toBe("");
  });

  it("says once that history started, without putting a problem in the workspace", async () => {
    const info = (await f.agent("/api/agent/info")).json;
    expect(info.problems).toEqual([]);
    const items = (await f.agent("/api/agent/inbox")).json.filter((i: any) => i.type === "history.started");
    expect(items.map((i: any) => i.actor)).toEqual(["system"]);
  });

  it("counts on each row every chip the tab would show", async () => {
    const s = await shown();
    const row = (await f.ui("/api/ui/collections")).json.collections[0].endpoints.find((e: any) => e.id === "pets.create");
    expect(row.payloads).toBe(s.payloads.length + s.history.length + s.examples.length);
    expect(s.history.length).toBeGreaterThan(0);
    // a payload file that does not load and an entry that lost its request file have no chip, so neither is counted
    writeFileSync(join(f.ws, "payloads", "petstore", "pets.create", "broken.yaml"), "name: only\n");
    rmSync(join(dir(), `${s.history[0].id}.json`));
    const after = await shown();
    const rowAfter = (await f.ui("/api/ui/collections")).json.collections[0].endpoints.find((e: any) => e.id === "pets.create");
    expect(rowAfter.payloads).toBe(after.payloads.length + after.history.length + after.examples.length);
    rmSync(join(f.ws, "payloads", "petstore", "pets.create", "broken.yaml"));
  });

  it("leaves the trashed endpoints of a folder that is called payloads or history", () => {
    const old = new Date(Date.now() - 400 * 86_400_000).toISOString().replace(/[:.]/g, "-");
    const kept = ["payloads/a.yaml", "payloads/sub/b.yaml", "history/c.yaml", "history/sub/d.yaml", `payloads/e.${old.slice(0, 4)}/f.yaml`].map((p) => join(f.ws, ".trash", "petstore", p));
    for (const p of kept) { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, "x"); }
    cleanUp(f.ws, 30);
    for (const p of kept) expect(existsSync(p), p).toBe(true);
  });

  it("empties the trash after 30 days, sooner where the keeping time says so, and leaves what it did not put there", () => {
    const stamp = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().replace(/[:.]/g, "-");
    const trash = join(f.ws, ".trash", "petstore");
    const put = (path: string, text = "x") => { mkdirSync(dirname(join(trash, path)), { recursive: true }); writeFileSync(join(trash, path), text); };
    const line = (h: string, daysAgo: number) => JSON.stringify({ h, at: new Date(Date.now() - daysAgo * 86_400_000).toISOString(), status: 200, env: "dev", actor: "human" }) + "\n";
    put(`payloads/a.one/old.${stamp(31)}.yaml`); put(`payloads/a.one/new.${stamp(1)}.yaml`);
    put(`payloads/a.two.${stamp(31)}/p.yaml`); put(`pets.old.${stamp(31)}.yaml`); put(`pets.new.${stamp(1)}.yaml`); put(`grp/sub/pets.deep.${stamp(31)}.yaml`); put("mine.yaml");
    put(`history/a.three.${stamp(31)}/runs.jsonl`);
    const recent = `history/a.four.${stamp(1)}`;
    put(`${recent}/runs.jsonl`, line("a".repeat(16), 100) + line("b".repeat(16), 2)); put(`${recent}/${"a".repeat(16)}.json`); put(`${recent}/${"b".repeat(16)}.json`);
    cleanUp(f.ws, 90);
    const names = (p: string) => (existsSync(join(trash, p)) ? readdirSync(join(trash, p)) : []);
    expect(names("payloads/a.one").map((n) => n.split(".")[0])).toEqual(["new"]);
    expect(names("payloads").filter((n) => n.startsWith("a.two"))).toEqual([]);
    expect(names("history").filter((n) => n.startsWith("a.three"))).toEqual([]);
    expect(names(recent).filter((n) => n.endsWith(".json"))).toEqual([`${"b".repeat(16)}.json`]);
    expect(names("").filter((n) => n.startsWith("pets.")).map((n) => n.split(".")[1])).toEqual(["new"]);
    expect(existsSync(join(trash, "grp"))).toBe(false);
    expect(existsSync(join(trash, "mine.yaml"))).toBe(true);
  });

  it("expires deleted feedback too, also beside the endpoints of a collection called feedback", () => {
    const days = (n: number) => Date.now() - n * 86_400_000;
    const trash = join(f.ws, ".trash", "feedback");
    mkdirSync(trash, { recursive: true });
    const old = [`20260101-000000-a.${days(31)}.md`, `ep.one.${new Date(days(31)).toISOString().replace(/[:.]/g, "-")}.yaml`];
    const kept = [`20260101-000000-b.${days(1)}.md`, "my-own-notes.md"];
    for (const n of [...old, ...kept]) writeFileSync(join(trash, n), "x");
    cleanUp(f.ws, 90);
    expect(readdirSync(trash).sort()).toEqual(kept.sort());
  });

  it("indexes every chip of every endpoint for the numbers in the tree, without any request", async () => {
    const index = (await f.ui("/api/ui/payload-index")).json;
    const s = await shown();
    const chips = index["petstore/pets.create"];
    expect(chips).toHaveLength(s.payloads.length + s.history.length + s.examples.length);
    expect(JSON.stringify(index)).not.toContain('"request"');
    expect(index["petstore/auth.login"]).toBeUndefined();
  });

  it("treats the same request made two ways as one", () => {
    const a = requestId(normalizeRequest({ query: { b: 1, a: "x", empty: "" }, headers: {}, body: { y: 2, x: 1 } }, false));
    expect(requestId(normalizeRequest({ body: { x: 1, y: 2 }, query: { a: "x", b: 1 }, path_params: {} }, false))).toBe(a);
    expect(requestId(normalizeRequest({ body: { n: 5, e: "" } }, true))).toBe(requestId(normalizeRequest({ body: { n: "5" } }, true)));
    expect(requestId(normalizeRequest({ body: { n: 5 } }, false))).not.toBe(requestId(normalizeRequest({ body: { n: "5" } }, false)));
  });

  it("lists a collection or a folder endpoint by endpoint, with when each thing was sent", async () => {
    await f.ui("/api/ui/folder/create", { collection: "petstore", folder: "grp" });
    await f.ui("/api/ui/folder/create", { collection: "petstore", folder: "grp/in" });
    await f.ui("/api/ui/endpoint/create", { collection: "petstore", id: "grp.one", method: "GET", path: "/one", folder: "grp" });
    await f.ui("/api/ui/endpoint/create", { collection: "petstore", id: "grp.two", method: "GET", path: "/two", folder: "grp/in" });
    const sent: Run = { at: new Date().toISOString(), status: 200, env: "dev", actor: "human" };
    for (const ep of ["grp.one", "grp.two"]) recordRun(f.ws, "petstore", ep, {}, sent, 0);   // two endpoints, the same empty request
    const scope = async (folder: string) => (await f.ui(`/api/ui/payload-scope?collection=petstore&folder=${folder}`)).json.endpoints;
    const grp = await scope("grp");
    expect(grp.map((e: any) => e.id).sort()).toEqual(["grp.one", "grp.two"]);
    expect(grp[0].history[0].id).toBe(grp[1].history[0].id);   // the page tells them apart by the endpoint
    expect(grp[0].history[0].uses).toEqual([sent.at]);
    expect((await scope("grp/in")).map((e: any) => e.id)).toEqual(["grp.two"]);
    const all = (await scope("")).map((e: any) => e.id);
    expect(all).toContain("pets.create");
    expect(all).not.toContain("auth.login");
    expect((await f.ui("/api/ui/payload-scope?collection=petstore&folder=../..")).status).toBe(500);
    const saved = (await shown()).payloads.find((p: any) => p.last_run);
    if (saved) expect(saved.uses[0]).toBe(saved.last_run.at);
  });

  it("goes to .trash with a deleted endpoint and follows a renamed collection", async () => {
    const src = (await f.ui("/api/ui/endpoint?collection=petstore&id=pets.list")).json;
    expect((await f.ui("/api/ui/endpoint/delete", { collection: "petstore", id: "pets.list", base_hash: src.hash })).status).toBe(200);
    expect(existsSync(join(f.ws, "history", "petstore", "pets.list"))).toBe(false);
    expect(readdirSync(join(f.ws, ".trash", "petstore", "history")).some((n) => n.startsWith("pets.list."))).toBe(true);
    await f.srv.close();   // a rename needs the server stopped
    await renameCollection(f.ws, "petstore", "petshop", f.secrets);
    expect(existsSync(join(f.ws, "history", "petshop", "pets.create", "runs.jsonl"))).toBe(true);
    expect(existsSync(join(f.ws, "history", "petstore"))).toBe(false);
  });
});
