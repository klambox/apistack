import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeAtomic } from "../src/core/atomic.js";
import { configDir } from "../src/core/config.js";
import { slugify } from "../src/core/workspace.js";
import { fixture, PASSWORD, type Fixture } from "./helpers.js";

describe("replacing a file in one step", () => {
  const dir = mkdtempSync(join(tmpdir(), "apistack-atomic-"));
  it("writes new and existing files and leaves no temporary file behind", () => {
    const f = join(dir, "a.json");
    writeAtomic(f, "one"); writeAtomic(f, "two");
    expect(readFileSync(f, "utf8")).toBe("two");
    expect(readdirSync(dir)).toEqual(["a.json"]);
  });
  it("keeps an existing file's permissions, and applies a stricter mode when the caller asks", () => {
    if (process.platform === "win32") return;
    const f = join(dir, "mode.json");
    writeFileSync(f, "x"); chmodSync(f, 0o640);
    writeAtomic(f, "y"); expect(statSync(f).mode & 0o777).toBe(0o640);
    writeAtomic(f, "z", { encoding: "utf8", mode: 0o600 }); expect(statSync(f).mode & 0o777).toBe(0o600);
    rmSync(f);
  });
  it("does not replace a file made read-only", () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const f = join(dir, "locked.yaml");
    writeFileSync(f, "keep"); chmodSync(f, 0o444);
    expect(() => writeAtomic(f, "new")).toThrow();
    expect(readFileSync(f, "utf8")).toBe("keep");
    chmodSync(f, 0o644);
  });
});

describe("one rule for ids", () => {
  it("the dialog's preview and the server make the same id from a title", () => {
    const source = readFileSync(join(__dirname, "..", "web", "js", "sidebar.js"), "utf8");
    const body = source.match(/const slug = \(t\) => ([^\n]+);/)![1];
    const preview = new Function("t", `return ${body};`) as (t: string) => string;
    for (const t of ["Shop API v2", "  --Orders & Billing--  ", "Cửa hàng Đồ ăn", "QA Árvíz", "a__b..c", "!!!"]) expect(preview(t)).toBe(slugify(t));
  });
});

describe("records and the per-user folder", () => {
  let f: Fixture;
  beforeAll(async () => { f = await fixture(); await f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PASSWORD } }); }, 30_000);
  afterAll(async () => { await f.close(); });
  it("tests run with a throwaway per-user folder", () => { expect(configDir()).toContain("apistack-"); });
  it("a damaged approval file does not hide the others", async () => {
    const asked = await f.agent("/api/agent/run", { collection: "petstore", endpoint: "pets.create", env: "dev", input: { body: { name: "Rex" } } });
    expect(asked.json.approval_id).toBeTruthy();
    writeFileSync(join(f.ws, "approvals", "broken.json"), "{ half");
    const list = await f.ui("/api/ui/approvals?all=1");
    expect(list.status).toBe(200);
    expect(list.json.map((a: { id: string }) => a.id)).toContain(asked.json.approval_id);
  });
});
