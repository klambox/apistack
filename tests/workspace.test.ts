import { cpSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadWorkspace } from "../src/core/workspace.js";
import { search } from "../src/core/search.js";
import { endpointCard } from "../src/core/card.js";
import { pending } from "../src/core/inbox.js";

const SAMPLE = join(dirname(fileURLToPath(import.meta.url)), "..", "samples", "petstore-workspace");
const copies: string[] = [];
function copySample(): string {
  const d = mkdtempSync(join(tmpdir(), "apistack-ws-"));
  cpSync(SAMPLE, d, { recursive: true });
  copies.push(d);
  return d;
}
afterEach(() => copies.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("loadWorkspace", () => {
  it("loads the sample with no problems", () => {
    const ws = loadWorkspace(SAMPLE);
    expect(ws.problems).toEqual([]);
    expect(ws.collections[0].endpoints).toHaveLength(5);
    expect(ws.flows).toHaveLength(1);
    expect(pending(ws.inbox)).toHaveLength(1);
  });

  it("rejects an endpoint without requires_human", () => {
    const d = copySample();
    const f = join(d, "collections/petstore/endpoints/pets.list.yaml");
    writeFileSync(f, readFileSync(f, "utf8").replace("requires_human: false\n", ""));
    const ws = loadWorkspace(d);
    expect(ws.problems.join("\n")).toMatch(/requires_human/);
    expect(ws.collections[0].endpoints.some((e) => e.id === "pets.list")).toBe(false);
  });

  it("rejects unknown fields so typos do not pass silently", () => {
    const d = copySample();
    const f = join(d, "collections/petstore/endpoints/pets.list.yaml");
    writeFileSync(f, readFileSync(f, "utf8") + "requires_humn: true\n");
    expect(loadWorkspace(d).problems.join("\n")).toMatch(/additional properties/);
  });

  it("flags a flow step that uses a login endpoint", () => {
    const d = copySample();
    const f = join(d, "flows/pet-lifecycle.yaml");
    writeFileSync(f, readFileSync(f, "utf8").replace("petstore/pets.get", "petstore/auth.login"));
    expect(loadWorkspace(d).problems.join("\n")).toMatch(/login endpoint/);
  });

  it("flags a flow step that points at a missing endpoint", () => {
    const d = copySample();
    const f = join(d, "flows/pet-lifecycle.yaml");
    writeFileSync(f, readFileSync(f, "utf8").replace("petstore/pets.get", "petstore/nope"));
    expect(loadWorkspace(d).problems.join("\n")).toMatch(/unknown endpoint/);
  });

  it("throws when the folder is not a workspace", () => {
    expect(() => loadWorkspace(tmpdir())).toThrow(/Not a workspace/);
  });
});

describe("search and cards", () => {
  const ws = loadWorkspace(SAMPLE);
  it("finds endpoints by id, path and summary words", () => {
    expect(search(ws, "delete pet")[0].endpoint.id).toBe("pets.delete");
    expect(search(ws, "login")[0].endpoint.id).toBe("auth.login");
    expect(search(ws, "/v1/pets/{petId}").map((h) => h.endpoint.id)).toContain("pets.get");
  });
  it("requires every word to match", () => {
    expect(search(ws, "delete unicorn")).toEqual([]);
  });
  it("renders a compact card with the safety fields", () => {
    const card = endpointCard("petstore", ws.collections[0].endpoints.find((e) => e.id === "pets.delete")!);
    expect(card).toContain("DELETE /v1/pets/{petId}");
    expect(card).toContain("requires_human: true");
    expect(card).toContain("marks: needs_review");
  });
});
