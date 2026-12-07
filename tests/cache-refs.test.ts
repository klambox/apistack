import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lastLoadStats } from "../src/core/filecache.js";
import { resolveRequest, snapshotHash } from "../src/core/runner.js";
import { checkAgainstContract } from "../src/core/schemas.js";
import { loadWorkspace } from "../src/core/workspace.js";

let ws: string; let dir: string; let eps: string; let sch: string;
const EP = (id: string, extra = "") => `schema_version: 1\nid: ${id}\nmethod: POST\npath: /${id}\nrequires_human: true\nsafety: write\n${extra}`;
const refBody = (ref: string) => `request:\n  body:\n    content_type: application/json\n    schema:\n      $ref: ${ref}\n`;
/** Files older than the racy window, so a second load is stat-only. */
const age = (...files: string[]) => { const t = new Date(Date.now() - 60_000); for (const f of files) utimesSync(f, t, t); };
const ageAll = (d = ws) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) ageAll(p); else age(p); } };
const load = () => loadWorkspace(ws);
const col = () => load().collections[0];
const put = (rel: string, text: string) => { mkdirSync(join(rel.startsWith("/") ? "" : ws, rel, ".."), { recursive: true }); writeFileSync(join(ws, rel), text); };

beforeEach(() => {
  ws = mkdtempSync(join(tmpdir(), "apistack-cache-"));
  dir = join(ws, "collections", "c"); eps = join(dir, "endpoints"); sch = join(dir, "schemas");
  mkdirSync(eps, { recursive: true }); mkdirSync(sch, { recursive: true });
  writeFileSync(join(ws, "apistack.yaml"), "schema_version: 1\nname: t\nenvironments:\n  - name: dev\n    url: http://localhost:1\n");
  writeFileSync(join(dir, "collection.yaml"), "schema_version: 1\nname: c\n");
});
afterEach(() => { rmSync(ws, { recursive: true, force: true }); });

describe("per-file cache", () => {
  it("parses every file once, then none, and only the edited file after an edit", () => {
    for (let i = 0; i < 20; i++) put(`collections/c/endpoints/e${i}.yaml`, EP(`e${i}`));
    ageAll();
    load(); const first = { ...lastLoadStats };
    expect(first.parsed).toBe(22);   // 20 endpoints + apistack.yaml + collection.yaml
    load(); expect(lastLoadStats.parsed).toBe(0); expect(lastLoadStats.reread).toBe(0); expect(lastLoadStats.files).toBe(22);
    put("collections/c/endpoints/e3.yaml", EP("e3", "summary: changed\n")); age(join(eps, "e3.yaml"));
    const c = col();
    expect(lastLoadStats.parsed).toBe(1);
    expect(c.endpoints.find((e) => e.id === "e3")!.summary).toBe("changed");
  });

  it("sees files added, deleted, renamed and moved with their folder", () => {
    put("collections/c/endpoints/a.yaml", EP("a")); put("collections/c/endpoints/b.yaml", EP("b")); ageAll();
    expect(col().endpoints.map((e) => e.id).sort()).toEqual(["a", "b"]);
    put("collections/c/endpoints/new.yaml", EP("n")); rmSync(join(eps, "a.yaml"));
    expect(col().endpoints.map((e) => e.id).sort()).toEqual(["b", "n"]);
    mkdirSync(join(eps, "sub")); renameSync(join(eps, "b.yaml"), join(eps, "sub", "b2.yaml"));
    const c = col();
    expect(c.folders.b).toBe("sub");
    mkdirSync(join(eps, "moved")); renameSync(join(eps, "sub", "b2.yaml"), join(eps, "moved", "b2.yaml"));
    expect(col().folders.b).toBe("moved");
    renameSync(join(eps, "moved"), join(eps, "again"));
    expect(col().folders.b).toBe("again");
  });

  it("catches an edit that keeps the size, and one that puts the old mtime back", () => {
    const f = join(eps, "a.yaml");
    put("collections/c/endpoints/a.yaml", EP("a", "summary: aaaa\n")); age(f); load();
    writeFileSync(f, EP("a", "summary: bbbb\n"));   // same length, new mtime
    expect(col().endpoints[0].summary).toBe("bbbb");
    age(f); load();
    writeFileSync(f, EP("a", "summary: cccc\n")); age(f);   // same length and an old mtime again: only ctime gives it away
    expect(col().endpoints[0].summary).toBe("cccc");
  });

  it("catches two writes in the same tick (racy window)", () => {
    const f = join(eps, "a.yaml");
    writeFileSync(f, EP("a", "summary: aaaa\n")); const t = new Date(); utimesSync(f, t, t); load();
    writeFileSync(f, EP("a", "summary: bbbb\n")); utimesSync(f, t, t);   // same size, same mtime
    expect(col().endpoints[0].summary).toBe("bbbb");
    expect(lastLoadStats.reread + lastLoadStats.parsed).toBeGreaterThan(0);
  });

  it("keeps reporting a broken file and clears it once fixed", () => {
    put("collections/c/endpoints/bad.yaml", "id: [oops\n"); ageAll();
    expect(load().problems.some((p) => p.includes("bad.yaml"))).toBe(true);
    expect(load().problems.some((p) => p.includes("bad.yaml"))).toBe(true);
    expect(lastLoadStats.parsed).toBe(0);
    put("collections/c/endpoints/bad.yaml", EP("bad"));
    const w = load();
    expect(w.problems).toEqual([]);
    expect(w.collections[0].endpoints.map((e) => e.id)).toEqual(["bad"]);
  });

  it("never hands two callers the same mutable object", () => {
    put("collections/c/endpoints/a.yaml", EP("a")); ageAll();
    const a = load(), b = load();
    expect(a.collections[0].endpoints).not.toBe(b.collections[0].endpoints);
    expect(a.collections[0]).not.toBe(b.collections[0]);
    expect(Object.isFrozen(a.collections[0].endpoints[0])).toBe(true);
    expect(() => { (a.collections[0].endpoints[0] as { summary?: string }).summary = "x"; }).toThrow();
    a.collections[0].endpoints.push(null as never);   // the arrays are the caller's own
    expect(load().collections[0].endpoints).toHaveLength(1);
  });
});

describe("$ref to shared schemas", () => {
  const pet = { type: "object", properties: { id: { type: "integer" }, name: { type: "string" } }, required: ["id"] };

  it("follows a $ref, nested across files, and leaves the raw file as written", () => {
    put("collections/c/schemas/owner.json", JSON.stringify({ type: "object", properties: { who: { type: "string" } } }));
    put("collections/c/schemas/pet.json", JSON.stringify({ ...pet, properties: { ...pet.properties, owner: { $ref: "schemas/owner.json", description: "the owner" } } }));
    put("collections/c/endpoints/a.yaml", EP("a", refBody("schemas/pet.json")));
    const w = load(); const c = w.collections[0];
    expect(w.problems).toEqual([]);
    const schema = (c.endpoints[0].request as any).body.schema;
    expect(schema.properties.owner).toEqual({ type: "object", properties: { who: { type: "string" } }, description: "the owner" });
    expect((c.raw.a.request as any).body.schema).toEqual({ $ref: "schemas/pet.json" });
    expect(checkAgainstContract(schema, { id: 1, owner: { who: "x" } })).toEqual([]);
    expect(checkAgainstContract(schema, { name: "x" }).length).toBeGreaterThan(0);
  });

  it("resolves path_params, query and every response", () => {
    put("collections/c/schemas/id.json", JSON.stringify({ type: "integer" }));
    put("collections/c/endpoints/a.yaml", EP("a", "request:\n  path_params:\n    id:\n      $ref: schemas/id.json\n  query:\n    n:\n      $ref: schemas/id.json\nresponses:\n  '200':\n    description: ok\n    schema:\n      $ref: schemas/id.json\n"));
    const ep = col().endpoints[0] as any;
    expect(ep.request.path_params.id).toEqual({ type: "integer" });
    expect(ep.request.query.n).toEqual({ type: "integer" });
    expect(ep.responses["200"].schema).toEqual({ type: "integer" });
  });

  it("resolves #/pointer into a file and local refs inside a schema file", () => {
    put("collections/c/schemas/all.json", JSON.stringify({ $defs: { id: { type: "integer" }, wrap: { type: "object", properties: { v: { $ref: "#/$defs/id" } } } } }));
    put("collections/c/endpoints/a.yaml", EP("a", refBody("'schemas/all.json#/$defs/wrap'")));
    const w = load();
    expect(w.problems).toEqual([]);
    expect((w.collections[0].endpoints[0].request as any).body.schema).toEqual({ type: "object", properties: { v: { type: "integer" } } });
  });

  it("reports a cycle with its chain, and still loads the endpoint", () => {
    put("collections/c/schemas/a.json", JSON.stringify({ type: "object", properties: { b: { $ref: "schemas/b.json" } } }));
    put("collections/c/schemas/b.json", JSON.stringify({ type: "object", properties: { a: { $ref: "schemas/a.json" } } }));
    put("collections/c/endpoints/e.yaml", EP("e", refBody("schemas/a.json")));
    const w = load();
    const p = w.problems.find((x) => x.includes("cycle"))!;
    expect(p).toContain("e.yaml");
    expect(p).toContain("request.body.schema");
    expect(p).toMatch(/a\.json.*b\.json.*a\.json/);
    expect(w.collections[0].endpoints).toHaveLength(1);
    expect(JSON.stringify(w.collections[0].endpoints[0])).not.toContain("$ref");
  });

  it("turns a missing file, bad JSON and a missing pointer into problems naming the endpoint and the ref", () => {
    put("collections/c/schemas/bad.json", "{ nope");
    put("collections/c/schemas/ok.json", "{}");
    put("collections/c/endpoints/m.yaml", EP("m", refBody("schemas/missing.json")));
    put("collections/c/endpoints/j.yaml", EP("j", refBody("schemas/bad.json")));
    put("collections/c/endpoints/p.yaml", EP("p", refBody("'schemas/ok.json#/nothing'")));
    const probs = load().problems;
    expect(probs.some((x) => x.includes("m.yaml") && x.includes("schemas/missing.json") && x.includes("does not exist"))).toBe(true);
    expect(probs.some((x) => x.includes("j.yaml") && x.includes("schemas/bad.json") && x.includes("JSON"))).toBe(true);
    expect(probs.some((x) => x.includes("p.yaml") && x.includes("nothing at"))).toBe(true);
  });

  it("rejects traversal, absolute paths, URLs and symlinks out of schemas/", () => {
    writeFileSync(join(ws, "secret.json"), "{\"type\":\"string\"}");
    const refs = ["schemas/../../../secret.json", "../secret.json", join(ws, "secret.json"), "schemas/..\\\\secret.json", "https://example.test/x.json", "C:/x.json"];
    try { symlinkSync(join(ws, "secret.json"), join(sch, "link.json")); symlinkSync(ws, join(sch, "dirlink")); refs.push("schemas/link.json", "schemas/dirlink/secret.json"); } catch { /* symlinks need rights on Windows: the other refs still run */ }
    refs.forEach((r, i) => put(`collections/c/endpoints/r${i}.yaml`, EP(`r${i}`, refBody(JSON.stringify(r)))));
    const w = load();
    for (let i = 0; i < refs.length; i++) {
      expect(w.problems.some((x) => x.includes(`r${i}.yaml`) && /not allowed|outside|does not exist/.test(x)), refs[i]).toBe(true);
    }
    expect(JSON.stringify(w.collections[0].endpoints)).not.toContain("string");
  });

  it("refreshes every endpoint that uses a shared file when the file changes", () => {
    put("collections/c/schemas/s.json", JSON.stringify({ type: "string" }));
    put("collections/c/endpoints/a.yaml", EP("a", refBody("schemas/s.json"))); put("collections/c/endpoints/b.yaml", EP("b", refBody("schemas/s.json")));
    ageAll();
    const t = (w = col()) => w.endpoints.map((e) => (e.request as any).body.schema.type);
    expect(t()).toEqual(["string", "string"]);
    const first = col().endpoints[0].request as any;
    expect(lastLoadStats.resolved).toBe(0);   // second load costs no resolving
    put("collections/c/schemas/s.json", JSON.stringify({ type: "integer" }));
    expect(t()).toEqual(["integer", "integer"]);
    expect(lastLoadStats.resolved).toBe(2);
    expect(first.body.schema.type).toBe("string");   // an earlier result is a snapshot
    rmSync(join(sch, "s.json"));
    expect(load().problems.some((p) => p.includes("does not exist"))).toBe(true);
  });

  it("gives the same approval hash with $ref and with the schema written inline", () => {
    put("collections/c/schemas/pet.json", JSON.stringify(pet));
    put("collections/c/endpoints/r.yaml", EP("x", refBody("schemas/pet.json")));
    const viaRef = col(); rmSync(join(eps, "r.yaml"));
    put("collections/c/endpoints/i.yaml", EP("x", `request:\n  body:\n    content_type: application/json\n    schema: ${JSON.stringify(pet)}\n`));
    const inline = col();
    const w = load(); const env = w.meta.environments[0];
    const h = (c: typeof viaRef) => snapshotHash("c", c.endpoints[0], "dev", resolveRequest(c.meta, c.endpoints[0], env, { body: { id: 1 } }));
    expect(h(viaRef)).toBe(h(inline));
    expect(JSON.stringify(viaRef.endpoints[0])).toBe(JSON.stringify(inline.endpoints[0]));
  });
});

describe("size warnings", () => {
  const big = (n: number) => `summary: ${"x".repeat(n)}\n`;
  it("warns, without an error, when a file or the workspace passes its limit", () => {
    put("collections/c/endpoints/big.yaml", EP("big", big(40 * 1024)));
    const w = load();
    expect(w.problems).toEqual([]);
    expect(w.warnings.some((x) => x.includes("big.yaml") && x.includes("30 KB") && x.includes("schemas dedupe"))).toBe(true);
  });
  it("takes the limits from apistack.yaml", () => {
    writeFileSync(join(ws, "apistack.yaml"), "schema_version: 1\nname: t\nlimits:\n  endpoint_file_kb: 1\n  workspace_kb: 2\nenvironments:\n  - name: dev\n");
    for (const i of [1, 2, 3]) put(`collections/c/endpoints/e${i}.yaml`, EP(`e${i}`, big(1500)));
    const w = load();
    expect(w.problems).toEqual([]);
    expect(w.warnings.filter((x) => x.includes("1 KB limit"))).toHaveLength(3);
    expect(w.warnings.some((x) => x.includes("limit for a workspace"))).toBe(true);
  });
  it("is quiet for a small workspace", () => {
    put("collections/c/endpoints/a.yaml", EP("a"));
    expect(load().warnings).toEqual([]);
  });
});

describe("a large workspace", () => {
  // 64 endpoints, 4 of them big with deeply nested schemas. Counted, not timed hard: the ratio only has to show the second load does a fraction of the work.
  const tree = (d: number): unknown => (d === 0 ? { type: "string" } : { type: "object", properties: Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`f${i}`, tree(d - 1)])) });
  it("reads every file once, then only stats them, and dedupe shrinks what the first read has to parse", async () => {
    const { stringify } = await import("yaml");
    const { dedupe } = await import("../src/core/dedupe.js");
    const big = tree(5);
    for (let i = 0; i < 64; i++) {
      const schema = i < 4 ? big : tree(2);
      put(`collections/c/endpoints/e${i}.yaml`, stringify({ schema_version: 1, id: `e${i}`, method: "POST", path: `/e${i}`, requires_human: true, safety: "write", request: { body: { content_type: "application/json", schema } } }));
    }
    ageAll();
    load(); const first = { ...lastLoadStats };
    expect(first.parsed).toBe(66);
    expect(first.endpointBytes).toBeGreaterThan(4 * 100 * 1024);
    load(); const second = { ...lastLoadStats };
    expect(second.parsed).toBe(0); expect(second.reread).toBe(0); expect(second.files).toBe(66);
    expect(second.ms).toBeLessThan(first.ms / 2);
    dedupe(ws, { apply: true }); ageAll();
    load(); const slim = { ...lastLoadStats };
    expect(slim.endpointBytes).toBeLessThan(first.endpointBytes / 3);
    expect(load().warnings).toEqual([]);
  });
});
