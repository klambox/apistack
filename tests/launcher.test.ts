import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const BIN = join(__dirname, "..", "bin", "apistack.mjs");
const run = (args: string[], cwd?: string) => execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", env: { ...process.env, APISTACK_WORKSPACE: "" } });

describe("launcher", () => {
  it("prints its version and help without loading anything", () => {
    const v = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")).version;
    expect(run(["--version"]).trim()).toBe(v);
    expect(run(["--help"])).toContain("apistack init");
  });

  it("creates a workspace, reads it with the CLI from the current folder, and refuses to overwrite", () => {
    const dir = mkdtempSync(join(tmpdir(), "apistack-init-"));
    expect(run(["init", dir, "--name", "Mine"])).toContain("Workspace created");
    expect(existsSync(join(dir, "collections"))).toBe(true);
    expect(run(["info"], dir)).toContain("Mine: 0 collection(s)");
    expect(() => run(["init", dir])).toThrow();
  });

  it("keeps run history out of git from the start, prints the payload schema and reports a payload that does not load", () => {
    const dir = mkdtempSync(join(tmpdir(), "apistack-pl-"));
    run(["init", dir]);
    expect(readFileSync(join(dir, ".gitignore"), "utf8").split("\n")).toEqual(expect.arrayContaining(["history/", ".trash/*/history/"]));
    expect(JSON.parse(run(["schema", "payload"])).$id).toBe("urn:apistack:schema:payload:1");
    mkdirSync(join(dir, "payloads", "shop", "orders.create"), { recursive: true });
    writeFileSync(join(dir, "payloads", "shop", "orders.create", "broken.yaml"), "name: only\n");
    const failed = (() => { try { run(["info"], dir); return ""; } catch (e) { return String((e as { stdout?: string }).stdout); } })();
    expect(failed).toContain("broken.yaml");
  });

  it("refuses to create a workspace inside this repository", () => {
    expect(() => run(["init", join(__dirname, "..", "my-data")])).toThrow();
    expect(existsSync(join(__dirname, "..", "my-data"))).toBe(false);
  });

  it("info --timing reports the load, and shows warnings apart from problems", () => {
    const dir = mkdtempSync(join(tmpdir(), "apistack-timing-"));
    run(["init", dir]);
    const out = run(["info", "--timing"], dir);
    expect(out).toMatch(/timing: loaded in \d+ ms, \d+ files looked at, \d+ parsed/);
    expect(JSON.parse(run(["info", "--timing", "--json"], dir)).timing.parsed).toBeGreaterThan(0);
    expect(JSON.parse(run(["info", "--json"], dir)).warnings).toEqual([]);
  });

  it("every subcommand answers --help, and endpoints can be filtered by --collection", () => {
    for (const c of ["init", "agents", "schemas", "import", "collection", "guide", "schema", "mcp", "serve"]) expect(run([c, "--help"])).toContain(`apistack ${c}`);
    const dir = mkdtempSync(join(tmpdir(), "apistack-cli3-"));
    run(["init", dir]);
    run(["collection", "create", "demo", "--base-path", "/api/v4", "--workspace", dir]);
    run(["collection", "create", "other", "--workspace", dir]);
    expect(run(["endpoints", "--collection", "demo", "--workspace", dir])).toBe("\n");
    expect(() => run(["endpoints", "--collection", "nope", "--workspace", dir])).toThrow();
    run(["collection", "rename", "other", "renamed", "--workspace", dir]);
    expect(existsSync(join(dir, "collections", "renamed", "collection.yaml"))).toBe(true);
    expect(existsSync(join(dir, "collections", "other"))).toBe(false);
  });

  it("runs import openapi and schemas dedupe from the command line", () => {
    const dir = mkdtempSync(join(tmpdir(), "apistack-cli2-"));
    run(["init", dir]);
    const spec = join(dir, "..", `spec-${Date.now()}.json`);
    writeFileSync(spec, JSON.stringify({ openapi: "3.0.0", info: { title: "T" }, paths: { "/a": { get: { operationId: "getA", responses: { "200": { description: "ok" } } } } } }));
    expect(run(["import", "openapi", spec, "--collection", "demo", "--dry-run", "--workspace", dir])).toContain("would create 1");
    expect(existsSync(join(dir, "collections", "demo"))).toBe(false);
    expect(run(["import", "openapi", spec, "--collection", "demo", "--workspace", dir])).toContain("created 1");
    expect(run(["schemas", "dedupe", "--workspace", dir])).toContain("nothing repeated");
    expect(() => run(["import", "openapi", spec, "--workspace", dir])).toThrow();
  });

  it("refuses to serve a folder that is not a workspace", () => {
    const dir = mkdtempSync(join(tmpdir(), "apistack-none-"));
    expect(() => run(["serve", dir])).toThrow();
  });
});

describe("agent instructions", () => {
  it("init writes AGENTS.md, agents refreshes only its own block, guide and schema print", () => {
    const dir = mkdtempSync(join(tmpdir(), "apistack-agents-"));
    run(["init", dir]);
    const f = join(dir, "AGENTS.md");
    const first = readFileSync(f, "utf8");
    expect(first).toContain("apistack guide");
    writeFileSync(f, "My own notes\n\n" + first, "utf8");
    run(["agents", dir]);
    const after = readFileSync(f, "utf8");
    expect(after.startsWith("My own notes")).toBe(true);
    expect(after.match(/apistack:begin/g)).toHaveLength(1);
    // The rules for big APIs are in the block, and every command they name exists.
    for (const t of ["apistack import openapi", "apistack schemas dedupe", "$ref: schemas/", "30 KB", "apistack info", "confidence: low"]) expect(after).toContain(t);
    for (const c of ["import openapi", "schemas dedupe"]) expect(run(["--help"])).toContain(`apistack ${c}`);
    run(["agents", dir]); run(["agents", dir]);
    expect(readFileSync(f, "utf8").match(/apistack:begin/g)).toHaveLength(1);   // a refresh never doubles the block
    const guide = run(["guide"]);
    for (const t of ["Shared schemas with $ref", "schemas/address.json", "#/json/pointer", "apistack schemas dedupe", "30 KB"]) expect(guide).toContain(t);
    expect(run(["guide"])).toContain("Never run an endpoint with `role: login`");
    expect(JSON.parse(run(["schema", "endpoint"])).title).toBeTruthy();
    expect(() => run(["schema", "nope"])).toThrow();
  });
});
