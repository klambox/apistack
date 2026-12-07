import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { canon, dedupe } from "../src/core/dedupe.js";
import { createCollection } from "../src/core/collection-admin.js";
import { importOpenapi, inferSafety } from "../src/core/openapi.js";
import { loadWorkspace } from "../src/core/workspace.js";

let ws: string; let eps: string;
beforeEach(() => {
  ws = mkdtempSync(join(tmpdir(), "apistack-dd-"));
  eps = join(ws, "collections", "c", "endpoints"); mkdirSync(eps, { recursive: true });
  writeFileSync(join(ws, "apistack.yaml"), "schema_version: 1\nname: t\nenvironments:\n  - name: dev\n    url: http://localhost:1\n");
  writeFileSync(join(ws, "collections", "c", "collection.yaml"), "schema_version: 1\nname: c\n");
});
afterEach(() => { rmSync(ws, { recursive: true, force: true }); });

const wide = (tag: string) => ({ type: "object", title: tag, properties: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`field${i}`, { type: "string", description: `the value number ${i} of the ${tag}` }])) });
const ep = (id: string, schema: unknown, extra: Record<string, unknown> = {}) => ({
  schema_version: 1, id, method: "POST", path: `/${id}`, requires_human: true, safety: "write",
  request: { body: { content_type: "application/json", schema } }, responses: { "200": { description: "ok", schema: { type: "string" } } }, ...extra,
});
const put = (id: string, e: unknown, comment = "") => writeFileSync(join(eps, `${id}.yaml`), comment + stringify(e));
const resolved = () => Object.fromEntries(loadWorkspace(ws).collections[0].endpoints.map((e) => [e.id, canon(e)]));

describe("schemas dedupe", () => {
  it("dry run writes nothing and reports; apply moves the repeated schema and keeps every endpoint equal", () => {
    put("a", ep("a", wide("thing"))); put("b", ep("b", wide("thing"))); put("small", ep("small", { type: "string" }));
    const before = resolved();
    const plan = dedupe(ws, { collection: "c" });
    expect(plan.applied).toBe(false);
    expect(existsSync(join(ws, "collections", "c", "schemas"))).toBe(false);
    expect(plan.collections[0].schemas).toHaveLength(1);
    expect(plan.collections[0].schemas[0].used_by).toEqual(["a", "b"]);
    expect(plan.collections[0].after.bytes).toBeLessThan(plan.collections[0].before.bytes);
    expect(resolved()).toEqual(before);

    const done = dedupe(ws, { collection: "c", apply: true });
    expect(done.collections[0].changed.sort()).toEqual(["a", "b"]);
    const w = loadWorkspace(ws);
    expect(w.problems).toEqual([]);
    expect(resolved()).toEqual(before);   // resolved, they are the same as before
    expect(readFileSync(join(eps, "a.yaml"), "utf8")).toContain("$ref: schemas/");
    expect(readFileSync(join(eps, "a.yaml"), "utf8").length).toBeLessThan(600);
    expect(readdirSync(join(ws, "collections", "c", "schemas"))).toHaveLength(1);
    expect(dedupe(ws, { apply: true }).collections[0].changed).toEqual([]);   // a second run finds nothing
  });

  it("leaves marked and verified endpoints untouched and lists them", () => {
    put("a", ep("a", wide("thing"))); put("b", ep("b", wide("thing")));
    put("m", ep("m", wide("thing"), { marks: ["human_verified"] })); put("n", ep("n", wide("thing"), { marks: ["do_not_modify"] })); put("v", ep("v", wide("thing"), { status: "verified" }));
    const textM = readFileSync(join(eps, "m.yaml"), "utf8");
    const r = dedupe(ws, { apply: true }).collections[0];
    expect(r.changed.sort()).toEqual(["a", "b"]);
    expect(r.skipped.map((s) => s.endpoint).sort()).toEqual(["m", "n", "v"]);
    expect(readFileSync(join(eps, "m.yaml"), "utf8")).toBe(textM);
    expect(dedupe(ws, { collection: "c", includeVerified: true }).collections[0].changed).toContain("v");
  });

  it("keeps comments in the files it edits and reuses an identical schema that already exists", () => {
    mkdirSync(join(ws, "collections", "c", "schemas"));
    writeFileSync(join(ws, "collections", "c", "schemas", "thing.json"), JSON.stringify(wide("thing")));
    put("a", ep("a", wide("thing")), "# keep this note\n");
    const r = dedupe(ws, { apply: true }).collections[0];
    expect(r.schemas).toEqual([]);   // nothing new: it points at thing.json
    const t = readFileSync(join(eps, "a.yaml"), "utf8");
    expect(t).toContain("# keep this note");
    expect(t).toContain("schemas/thing.json");
    expect(loadWorkspace(ws).problems).toEqual([]);
  });

  it("puts every file back when a write fails half way", () => {
    put("a", ep("a", wide("thing"))); put("b", ep("b", wide("thing")));
    const before = { a: readFileSync(join(eps, "a.yaml"), "utf8"), b: readFileSync(join(eps, "b.yaml"), "utf8") };
    chmodSync(join(eps, "b.yaml"), 0o444);   // the second endpoint cannot be written
    try {
      if (process.getuid?.() === 0) return;   // root writes through a read-only file
      expect(() => dedupe(ws, { apply: true })).toThrow(/rolled back/);
    } finally { chmodSync(join(eps, "b.yaml"), 0o644); }
    expect(readFileSync(join(eps, "a.yaml"), "utf8")).toBe(before.a);
    expect(readFileSync(join(eps, "b.yaml"), "utf8")).toBe(before.b);
    expect(readdirSync(join(ws, "collections", "c", "schemas"))).toEqual([]);
    expect(loadWorkspace(ws).problems).toEqual([]);
  });

  it("is an error to name a collection that does not exist", () => {
    expect(() => dedupe(ws, { collection: "nope" })).toThrow(/No collection "nope"/);
  });

  it("extracts a repeated sub-schema nested inside different endpoints", () => {
    const addr = wide("address");
    put("a", ep("a", { type: "object", properties: { home: addr, note: { type: "string" } } }));
    put("b", ep("b", { type: "object", properties: { work: addr } }));
    const before = resolved();
    const r = dedupe(ws, { apply: true }).collections[0];
    expect(r.schemas.some((s) => s.file === "schemas/address.json")).toBe(true);
    expect(resolved()).toEqual(before);
  });
});

const SPEC = {
  openapi: "3.0.3", info: { title: "Pet Shop", description: "Demo" }, servers: [{ url: "https://shop.example.test/v2" }],
  paths: {
    "/pets": {
      get: { operationId: "listPets", tags: ["pets"], summary: "List pets", parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/Pet" } } } } } } },
      post: { operationId: "createPet", tags: ["pets"], requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } }, responses: { "201": { description: "made" }, "4XX": { description: "bad" } } },
    },
    "/pets/{id}": {
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      get: { operationId: "getPetById", tags: ["pets"], responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } } } },
      delete: { operationId: "removePet", tags: ["admin", "pets"], responses: { "204": { description: "gone" } } },
    },
    "/search": { post: { summary: "Search pets", responses: { "200": { description: "ok" } } } },
  },
  components: { schemas: { Pet: { type: "object", required: ["name"], properties: { name: { type: "string" }, nick: { type: "string", nullable: true }, owner: { $ref: "#/components/schemas/Owner" } } }, Owner: { type: "object", properties: { pets: { type: "array", items: { $ref: "#/components/schemas/Pet" } } } } } },
};
const imp = (o: Partial<Parameters<typeof importOpenapi>[2]> = {}, spec: unknown = SPEC) => importOpenapi(ws, JSON.stringify(spec), { collection: "shop", sourceName: "petshop.json", ...o });

describe("import openapi", () => {
  it("makes draft endpoints with shared schemas, folders by tag and a saved copy of the spec", () => {
    const r = imp({ byTag: true });
    expect(r.problems).toEqual([]);
    expect(r.created.sort()).toEqual(["create-pet", "get-pet-by-id", "list-pets", "remove-pet", "search"]);
    expect(r.schemas.sort()).toEqual(["schemas/owner.json", "schemas/pet.json"]);
    expect(existsSync(join(ws, "collections", "shop", "endpoints", "pets", "list-pets.yaml"))).toBe(true);
    expect(existsSync(join(ws, "collections", "shop", "endpoints", "admin", "remove-pet.yaml"))).toBe(true);
    expect(existsSync(join(ws, "collections", "shop", "endpoints", "search.yaml"))).toBe(true);
    expect(existsSync(join(ws, "sources", "petshop.json"))).toBe(true);
    const w = loadWorkspace(ws);
    expect(w.problems).toEqual([]);
    const col = w.collections.find((c) => c.meta.name === "shop")!;
    expect(col.meta.title).toBe("Pet Shop");
    const del = col.endpoints.find((e) => e.id === "remove-pet")!;
    expect(del.status).toBe("draft"); expect(del.requires_human).toBe(true); expect(del.safety).toBe("destructive");
    expect(col.endpoints.find((e) => e.id === "list-pets")!.safety).toBe("read");
    expect(col.endpoints.find((e) => e.id === "search")!.safety).toBe("read");   // a POST whose verb is search is a read
    for (const e of col.endpoints) expect((e as any).provenance.confidence).toBe("low");
    expect(col.raw["create-pet"].request).toEqual({ body: { content_type: "application/json", schema: { $ref: "schemas/pet.json" } } });
    expect((col.endpoints.find((e) => e.id === "get-pet-by-id")!.request as any).path_params.id).toEqual({ type: "string" });
    // recursion Pet -> Owner -> Pet is cut once, the nullable became a type list, and nothing is a cycle
    expect(JSON.parse(readFileSync(join(ws, "collections", "shop", "schemas", "pet.json"), "utf8")).properties.nick.type).toEqual(["string", "null"]);
    expect(r.notes.some((n) => n.includes("refers back"))).toBe(true);
    expect(r.notes.some((n) => n.includes("/v2"))).toBe(true);   // the server path is suggested, not applied
    expect(r.notes.some((n) => n.includes("4XX"))).toBe(true);
  });

  it("does not overwrite marked, verified or existing endpoints, and --overwrite only replaces plain ones", () => {
    imp();
    const dir = join(ws, "collections", "shop", "endpoints");
    const edit = (id: string, patch: Record<string, unknown>) => { const f = join(dir, `${id}.yaml`); writeFileSync(f, stringify({ ...parse(readFileSync(f, "utf8")), ...patch })); };
    edit("list-pets", { marks: ["human_verified"] }); edit("create-pet", { summary: "mine" }); edit("get-pet-by-id", { status: "verified" });
    const again = imp();
    expect(again.created).toEqual([]);
    expect(again.skipped.find((s) => s.id === "list-pets")!.why).toContain("human_verified");
    expect(again.skipped.find((s) => s.id === "create-pet")!.why).toContain("--overwrite");
    const over = imp({ overwrite: true });
    expect(over.overwritten.sort()).toEqual(["create-pet", "remove-pet", "search"]);
    expect(over.skipped.map((s) => s.id).sort()).toEqual(["get-pet-by-id", "list-pets"]);
    expect(parse(readFileSync(join(dir, "list-pets.yaml"), "utf8")).marks).toEqual(["human_verified"]);
  });

  it("keeps an existing shared schema and says when it differs from the document", () => {
    imp();
    const f = join(ws, "collections", "shop", "schemas", "pet.json");
    writeFileSync(f, JSON.stringify({ type: "object", description: "my own edit" }));
    const r = imp({ overwrite: true });
    expect(JSON.parse(readFileSync(f, "utf8")).description).toBe("my own edit");
    expect(r.notes.some((n) => n.includes("schemas/pet.json") && n.includes("DIFFERS"))).toBe(true);
    expect(r.notes.some((n) => n.includes("schemas/owner.json") && n.includes("matches"))).toBe(true);
  });

  it("points provenance at the saved copy, with a hash suffix when the name was taken by another document", () => {
    mkdirSync(join(ws, "sources"), { recursive: true });
    writeFileSync(join(ws, "sources", "petshop.json"), "{\"older\": true}");
    const r = imp();
    expect(r.source).toMatch(/^sources\/petshop-[0-9a-f]{8}\.json$/);
    expect(existsSync(join(ws, r.source))).toBe(true);
    expect(readFileSync(join(ws, "sources", "petshop.json"), "utf8")).toBe("{\"older\": true}");
    const ep = loadWorkspace(ws).collections.find((c) => c.meta.name === "shop")!.endpoints[0] as any;
    expect(ep.provenance.source).toBe(r.source);
  });

  it("names endpoints from the path (well.create), guesses safety from the verb, and makes the login endpoint a login", () => {
    const op = { responses: { "200": { description: "ok" } } };
    const spec = { openapi: "3.0.1", info: { title: "DI" }, paths: {
      "/api/v4/well/create": { post: op }, "/api/v4/well/getdata": { post: op }, "/api/v4/well/forcesync": { post: op }, "/api/v4/well/open": { post: op },
      "/api/v4/well/templates": { get: op }, "/api/v4/well/{id}": { delete: op }, "/api/v4/well/{id}/lock": { post: op }, "/api/v4/export/compare": { post: op },
      "/api/v4/well/remove": { post: op },
      "/api/authenticate/login": { post: { ...op, security: [] } },
    } };
    createCollection(ws, "v4", { basePath: "/api/v4", loginFromImport: true });
    const r = imp({ collection: "v4" }, spec);
    expect(r.problems).toEqual([]);
    const col = loadWorkspace(ws).collections.find((c) => c.meta.name === "v4")!;
    const by = Object.fromEntries(col.endpoints.map((e) => [e.id, e])) as Record<string, any>;
    expect(Object.keys(by).sort()).toEqual(["auth.login", "export.compare", "well", "well.create", "well.forcesync", "well.getdata", "well.lock", "well.open", "well.remove", "well.templates"]);
    const safety = (id: string) => by[id].safety;
    expect(safety("well.getdata")).toBe("read"); expect(safety("well.open")).toBe("read"); expect(safety("well.templates")).toBe("read"); expect(safety("export.compare")).toBe("read");
    expect(safety("well.create")).toBe("write"); expect(safety("well.forcesync")).toBe("write"); expect(safety("well.lock")).toBe("write");
    expect(safety("well")).toBe("destructive"); expect(safety("well.remove")).toBe("destructive");
    for (const e of Object.values(by)) { expect(e.provenance.confidence).toBe("low"); expect(e.requires_human).toBe(true); }
    expect(by["auth.login"]).toMatchObject({ role: "login", auth: { none: true }, base_path: "", path: "/api/authenticate/login" });
    expect(by["well.create"].path).toBe("/well/create");
    expect(by["well.create"].role).toBeUndefined();
  });
  it("guesses an unclear verb as write, never read", () => {
    expect(inferSafety("POST", "/api/v4/well/process", "", "")).toBe("write");
    expect(inferSafety("GET", "/x/y", "", "")).toBe("read");
    expect(inferSafety("PUT", "/x/{id}", "", "")).toBe("write");
    expect(inferSafety("GET", "/x/clear", "", "")).toBe("destructive");
  });

  it("strips a collection's base_path, and a dry run writes nothing", () => {
    mkdirSync(join(ws, "collections", "shop"), { recursive: true });
    writeFileSync(join(ws, "collections", "shop", "collection.yaml"), "schema_version: 1\nname: shop\nbase_path: /v2\n");
    const spec = { ...SPEC, paths: { "/v2/pets": { get: { operationId: "listPets", responses: { "200": { description: "ok" } } } } } };
    const dry = imp({ dryRun: true }, spec);
    expect(dry.created).toEqual(["list-pets"]);
    expect(existsSync(join(ws, "collections", "shop", "endpoints"))).toBe(false);
    imp({}, spec);
    expect(loadWorkspace(ws).collections.find((c) => c.meta.name === "shop")!.endpoints[0].path).toBe("/pets");
  });

  it("refuses Swagger 2 and non-specs with a clear message", () => {
    expect(() => imp({}, { swagger: "2.0", paths: {} })).toThrow(/Swagger 2/);
    expect(() => imp({}, { hello: 1 })).toThrow(/OpenAPI 3/);
    expect(() => imp({ collection: "Bad Name" })).toThrow(/lowercase/);
  });
});
