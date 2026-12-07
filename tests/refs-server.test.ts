import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, type Fixture } from "./helpers.js";

let f: Fixture; let file: string;
beforeAll(async () => {
  f = await fixture();
  const col = join(f.ws, "collections", "petstore");
  mkdirSync(join(col, "schemas"), { recursive: true });
  writeFileSync(join(col, "schemas", "pet.json"), JSON.stringify({ type: "object", required: ["id"], properties: { id: { type: "integer" } } }));
  file = join(col, "endpoints", "pets.shared.yaml");
  writeFileSync(file, "schema_version: 1\nid: pets.shared\nmethod: GET\npath: /v1/pets/7\nrequires_human: false\nsafety: read\nresponses:\n  '200':\n    description: ok\n    schema:\n      $ref: schemas/pet.json\n");
});
afterAll(async () => { await f.close(); });

describe("$ref through the server", () => {
  it("the editor gets the file as written and the run form gets the resolved schema", async () => {
    const r = (await f.ui("/api/ui/endpoint?collection=petstore&id=pets.shared")).json;
    expect(r.raw.responses["200"].schema).toEqual({ $ref: "schemas/pet.json" });
    expect(r.endpoint.responses["200"].schema.required).toEqual(["id"]);
    expect(r.yaml).toContain("$ref: schemas/pet.json");
  });

  it("the agent card shows the full schema, and validation uses it", async () => {
    const card = (await f.agent("/api/agent/endpoint?collection=petstore&id=pets.shared")).json;
    expect(JSON.stringify(card)).toContain("integer");
    const bad = await f.ui("/api/ui/validate", { collection: "petstore", id: "pets.shared", part: "200", value: { name: "x" } });
    expect(bad.json.problems.length).toBeGreaterThan(0);
    expect((await f.ui("/api/ui/validate", { collection: "petstore", id: "pets.shared", part: "200", value: { id: 1 } })).json.problems).toEqual([]);
  });

  it("refuses to promote into a schema that comes from a shared file, and leaves the file as it was", async () => {
    const before = readFileSync(file, "utf8");
    const r = await f.ui("/api/ui/observed/promote", { collection: "petstore", id: "pets.shared", part: "200", paths: "all" });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(r.json)).toContain("schemas/");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("sees a hand edit of the endpoint file and of the shared file on the next request", async () => {
    writeFileSync(join(f.ws, "collections", "petstore", "schemas", "pet.json"), JSON.stringify({ type: "object", required: ["id", "name"], properties: { id: { type: "integer" } } }));
    expect((await f.ui("/api/ui/endpoint?collection=petstore&id=pets.shared")).json.endpoint.responses["200"].schema.required).toEqual(["id", "name"]);
    writeFileSync(file, readFileSync(file, "utf8").replace("safety: read", "safety: read\nsummary: edited by hand"));
    expect((await f.ui("/api/ui/endpoint?collection=petstore&id=pets.shared")).json.endpoint.summary).toBe("edited by hand");
  });

  it("agent info carries warnings next to problems", async () => {
    const info = (await f.agent("/api/agent/info")).json;
    expect(info.warnings).toEqual([]);
    expect(Array.isArray(info.problems)).toBe(true);
  });
});
