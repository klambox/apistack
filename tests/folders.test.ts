import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, type Fixture } from "./helpers.js";
import { loadWorkspace } from "../src/core/workspace.js";

let f: Fixture; let eps: string;
const EP = (id: string, path = "/x") => `schema_version: 1\nid: ${id}\nmethod: GET\npath: ${path}\nrequires_human: true\nsafety: read\nauth: { none: true }\n`;
const col = () => loadWorkspace(f.ws).collections.find((c) => c.meta.name === "petstore")!;
const get = (id: string) => f.ui(`/api/ui/endpoint?collection=petstore&id=${id}`);

beforeAll(async () => {
  f = await fixture();
  eps = join(f.ws, "collections", "petstore", "endpoints");
  mkdirSync(join(eps, "auth"), { recursive: true });
  mkdirSync(join(eps, "a", "b"), { recursive: true });
  writeFileSync(join(eps, "auth", "login2.yaml"), EP("auth.token", "/token"));
  writeFileSync(join(eps, "a", "b", "deep.yaml"), EP("deep.one", "/deep"));
});
afterAll(async () => { await f.close(); });

describe("endpoints in subfolders", () => {
  it("loads nested files with the folder they sit in, and lists empty folders", () => {
    mkdirSync(join(eps, "empty"), { recursive: true });
    const c = col();
    expect(c.folders["auth.token"]).toBe("auth");
    expect(c.folders["deep.one"]).toBe("a/b");
    expect(c.folders["pets.list"]).toBe("");
    expect(c.folderList).toEqual(expect.arrayContaining(["a", "a/b", "auth", "empty"]));
  });
  it("reports a duplicate id across two folders", () => {
    writeFileSync(join(eps, "a", "dup.yaml"), EP("auth.token", "/dup"));
    expect(loadWorkspace(f.ws).problems.join("\n")).toContain('duplicate endpoint id "auth.token"');
    // clean up so later tests have a valid workspace
    unlinkSync(join(eps, "a", "dup.yaml"));
  });
  it("skips dot-folders and symlinked folders", () => {
    mkdirSync(join(eps, ".hidden"), { recursive: true });
    writeFileSync(join(eps, ".hidden", "h.yaml"), EP("hidden.one"));
    mkdirSync(join(f.ws, "outside"), { recursive: true });
    writeFileSync(join(f.ws, "outside", "o.yaml"), EP("outside.one"));
    try { symlinkSync(join(f.ws, "outside"), join(eps, "link")); } catch { return; }   // symlinks may need rights on Windows
    const ids = col().endpoints.map((e) => e.id);
    expect(ids).not.toContain("hidden.one");
    expect(ids).not.toContain("outside.one");
  });
  it("reads, patches and deletes a nested endpoint", async () => {
    const g = await get("auth.token");
    expect(g.status).toBe(200);
    const r = await f.ui("/api/ui/endpoint/patch", { collection: "petstore", id: "auth.token", patch: { summary: "Get a token" }, base_hash: g.json.hash });
    expect(r.json.changed).toEqual(["summary"]);
    expect(readFileSync(join(eps, "auth", "login2.yaml"), "utf8")).toContain("Get a token");
    const d = await f.ui("/api/ui/endpoint/delete", { collection: "petstore", id: "deep.one", base_hash: (await get("deep.one")).json.hash });
    expect(d.status).toBe(200);
    expect(existsSync(join(eps, "a", "b", "deep.yaml"))).toBe(false);
  });
});

describe("create, move and folder rules", () => {
  const create = (body: object) => f.ui("/api/ui/endpoint/create", { collection: "petstore", method: "GET", ...body });
  it("creates an endpoint inside a folder, creating the folders", async () => {
    const r = await create({ id: "orders.list", path: "/orders", folder: "shop/orders", body: "none" });
    expect(r.status).toBe(200);
    expect(existsSync(join(eps, "shop", "orders", "orders.list.yaml"))).toBe(true);
    expect(col().folders["orders.list"]).toBe("shop/orders");
  });
  it("refuses folder names that could leave endpoints/", async () => {
    for (const folder of ["..", "../x", "/abs", "a/../b", ".x", "a\\b", "Up", "a//b"]) {
      const r = await create({ id: "bad.one", path: "/b", folder });
      expect(r.status, folder).toBeGreaterThanOrEqual(400);
    }
    expect(existsSync(join(f.ws, "collections", "petstore", "bad.one.yaml"))).toBe(false);
    expect(col().endpoints.some((e) => e.id === "bad.one")).toBe(false);
  });
  it("refuses an id that already exists in another folder", async () => {
    expect((await create({ id: "auth.token", path: "/again", folder: "other" })).status).toBeGreaterThanOrEqual(400);
    expect(existsSync(join(eps, "other"))).toBe(false);
  });
  it("moves an endpoint and keeps its content and id", async () => {
    const before = readFileSync(join(eps, "auth", "login2.yaml"), "utf8");
    const g = await get("auth.token");
    const r = await f.ui("/api/ui/endpoint/move", { collection: "petstore", id: "auth.token", folder: "security", base_hash: g.json.hash });
    expect(r.status).toBe(200);
    expect(existsSync(join(eps, "auth", "login2.yaml"))).toBe(false);
    expect(readFileSync(join(eps, "security", "login2.yaml"), "utf8")).toBe(before);
    expect(col().folders["auth.token"]).toBe("security");
  });
  it("refuses a stale hash, a bad folder, and a name collision", async () => {
    expect((await f.ui("/api/ui/endpoint/move", { collection: "petstore", id: "auth.token", folder: "x", base_hash: "nope" })).status).toBeGreaterThanOrEqual(400);
    const h = (await get("auth.token")).json.hash;
    expect((await f.ui("/api/ui/endpoint/move", { collection: "petstore", id: "auth.token", folder: "../x", base_hash: h })).status).toBeGreaterThanOrEqual(400);
    mkdirSync(join(eps, "taken"), { recursive: true });
    writeFileSync(join(eps, "taken", "login2.yaml"), "");   // same file name in the target folder
    const clash = await f.ui("/api/ui/endpoint/move", { collection: "petstore", id: "auth.token", folder: "taken", base_hash: h });
    expect(clash.status).toBeGreaterThanOrEqual(400);
    expect(existsSync(join(eps, "security", "login2.yaml"))).toBe(true);
  });
});

describe("folders", () => {
  it("creates an empty folder and deletes it only while empty", async () => {
    expect((await f.ui("/api/ui/folder/create", { collection: "petstore", folder: "fresh/inner" })).status).toBe(200);
    expect(col().folderList).toContain("fresh/inner");
    expect((await f.ui("/api/ui/folder/delete", { collection: "petstore", folder: "fresh" })).status).toBeGreaterThanOrEqual(400);   // not empty: holds inner
    expect((await f.ui("/api/ui/folder/delete", { collection: "petstore", folder: "fresh/inner" })).status).toBe(200);
    expect((await f.ui("/api/ui/folder/delete", { collection: "petstore", folder: "security" })).status).toBeGreaterThanOrEqual(400);   // holds an endpoint
    expect(existsSync(join(eps, "security", "login2.yaml"))).toBe(true);
  });
  it("refuses a bad folder name", async () => {
    expect((await f.ui("/api/ui/folder/create", { collection: "petstore", folder: "../x" })).status).toBeGreaterThanOrEqual(400);
  });
});

describe("delete a folder with its endpoints", () => {
  const del = (folder: string, withEndpoints = true) => f.ui("/api/ui/folder/delete", { collection: "petstore", folder, with_endpoints: withEndpoints });
  const mk = (rel: string, id: string) => { mkdirSync(join(eps, ...rel.split("/").slice(0, -1)), { recursive: true }); writeFileSync(join(eps, ...rel.split("/")), EP(id, "/" + id)); };

  it("moves every endpoint, at any depth, to .trash and removes the folders", async () => {
    mk("bulk/one.yaml", "bulk.one"); mk("bulk/sub/two.yaml", "bulk.two"); mk("bulk/sub/deeper/three.yaml", "bulk.three");
    const r = await del("bulk");
    expect(r.status).toBe(200);
    expect(r.json.endpoints).toBe(3);
    expect(existsSync(join(eps, "bulk"))).toBe(false);
    const ids = col().endpoints.map((e) => e.id);
    expect(ids).not.toContain("bulk.one");
    const trash = join(f.ws, ".trash", "petstore", "bulk");
    expect(readdirSync(trash).some((n) => n.startsWith("one."))).toBe(true);
    expect(readdirSync(join(trash, "sub", "deeper")).some((n) => n.startsWith("three."))).toBe(true);
    expect(readFileSync(join(trash, "sub", readdirSync(join(trash, "sub")).find((n) => n.startsWith("two."))!), "utf8")).toContain("id: bulk.two");
  });
  it("is refused, with nothing deleted, when a login profile uses an endpoint inside", async () => {
    // petstore's shop-user profile logs in through auth.login: move that real endpoint into the folder.
    const g = await get("auth.login");
    const m = await f.ui("/api/ui/endpoint/move", { collection: "petstore", id: "auth.login", folder: "keep", base_hash: g.json.hash });
    expect(m.status).toBe(200);
    mk("keep/other.yaml", "keep.other");
    const r = await del("keep");
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(existsSync(join(eps, "keep", "other.yaml"))).toBe(true);
    expect(existsSync(join(eps, "keep", "auth.login.yaml"))).toBe(true);
    expect(existsSync(join(f.ws, ".trash", "petstore", "keep"))).toBe(false);
  });
  it("is refused when the folder holds something that is not an endpoint file", async () => {
    mk("notes/a.yaml", "notes.a");
    writeFileSync(join(eps, "notes", "README.md"), "keep me");
    expect((await del("notes")).status).toBeGreaterThanOrEqual(400);
    expect(existsSync(join(eps, "notes", "a.yaml"))).toBe(true);
    expect(readFileSync(join(eps, "notes", "README.md"), "utf8")).toBe("keep me");
  });
  it("still refuses a non-empty folder when with_endpoints is not set", async () => {
    mk("plain/x.yaml", "plain.x");
    expect((await del("plain", false)).status).toBeGreaterThanOrEqual(400);
    expect(existsSync(join(eps, "plain", "x.yaml"))).toBe(true);
  });
  it("refuses bad folder names", async () => {
    for (const folder of ["..", "../x", "", "/abs"]) expect((await del(folder)).status, folder).toBeGreaterThanOrEqual(400);
  });
});

describe("review hardening", () => {
  const mk = (rel: string, id: string) => { mkdirSync(join(eps, ...rel.split("/").slice(0, -1)), { recursive: true }); writeFileSync(join(eps, ...rel.split("/")), EP(id, "/" + id)); };

  it("finds an endpoint by the id inside the file, not by a file that is only named like it", async () => {
    mk("fa/x.yaml", "name.y");   // the real "name.y", under another file name
    mk("fb/name.y.yaml", "name.z");   // a decoy: named like the id, but it holds another id
    const g = await get("name.y");
    expect(g.status).toBe(200);
    expect(g.json.endpoint.id).toBe("name.y");
    const r = await f.ui("/api/ui/endpoint/patch", { collection: "petstore", id: "name.y", patch: { summary: "right one" }, base_hash: g.json.hash });
    expect(r.json.changed).toEqual(["summary"]);
    expect(readFileSync(join(eps, "fa", "x.yaml"), "utf8")).toContain("right one");
    expect(readFileSync(join(eps, "fb", "name.y.yaml"), "utf8")).not.toContain("right one");
  });
  it("reports folders the tool cannot work with instead of showing them silently", () => {
    mkdirSync(join(eps, "Bad Name"), { recursive: true });
    mkdirSync(join(eps, "d1", "d2", "d3", "d4", "d5"), { recursive: true });
    writeFileSync(join(eps, "d1", "d2", "d3", "d4", "d5", "z.yaml"), EP("too.deep"));
    const text = loadWorkspace(f.ws).problems.join("\n");
    expect(text).toContain("Bad Name: folder names use lowercase");
    expect(text).toContain("d1/d2/d3/d4/d5");
    expect(col().endpoints.some((e) => e.id === "too.deep")).toBe(false);
  });
  it("refuses a title that is not text", async () => {
    const r = await f.ui("/api/ui/collections/update", { name: "petstore", patch: { title: 5 } });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
  });

  it("refuses to delete a folder that holds a file which does not load, and keeps every file", async () => {
    mk("mixed/good.yaml", "mixed.good");
    writeFileSync(join(eps, "mixed", "broken.yaml"), "id: [unclosed\n  nope");
    const r = await f.ui("/api/ui/folder/delete", { collection: "petstore", folder: "mixed", with_endpoints: true });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(existsSync(join(eps, "mixed", "good.yaml"))).toBe(true);
    expect(existsSync(join(eps, "mixed", "broken.yaml"))).toBe(true);
    expect(existsSync(join(f.ws, ".trash", "petstore", "mixed"))).toBe(false);
  });
});
