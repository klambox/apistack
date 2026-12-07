import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalWorkspace, workspaceFile, workspaceHash } from "../src/core/workspace-key.js";

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const folder = () => join(realpathSync.native(mkdtempSync(join(tmpdir(), "apistack-key-"))), "MyWork");
const windows = process.platform === "win32";

describe("workspace key", () => {
  it("keeps the key it always had for a path in its on-disk casing", () => {
    const ws = folder(); mkdirSync(ws);
    expect(workspaceHash(ws)).toBe(hash(resolve(ws)));
    expect(workspaceHash(ws + "/")).toBe(workspaceHash(ws));
  });

  it("leaves a folder that does not exist as typed", () => {
    expect(canonicalWorkspace(join(tmpdir(), "No-Such-Folder"))).toBe(resolve(tmpdir(), "No-Such-Folder"));
  });

  it.runIf(windows)("gives every casing of one folder the same key (Windows)", () => {
    const ws = folder(); mkdirSync(ws);
    expect(canonicalWorkspace(ws.toLowerCase())).toBe(ws);
    expect(canonicalWorkspace(ws.toUpperCase())).toBe(ws);
  });

  it.runIf(windows)("moves a file written under another casing, and never overwrites (Windows)", () => {
    const ws = folder(); mkdirSync(ws);
    const config = mkdtempSync(join(tmpdir(), "apistack-config-")), dir = join(config, "watch");
    mkdirSync(dir);
    const old = join(dir, hash(ws.toLowerCase()) + ".json");
    writeFileSync(old, "old");
    // Opened with the right casing now; the earlier spelling is only known from the recent list.
    const file = workspaceFile(config, "watch", ws, ".json", () => [ws.toLowerCase()]);
    expect(readFileSync(file, "utf8")).toBe("old");
    expect(existsSync(old)).toBe(false);
    writeFileSync(old, "stale");
    expect(readFileSync(workspaceFile(config, "watch", ws.toLowerCase(), ".json"), "utf8")).toBe("old");
    expect(existsSync(old)).toBe(true);
  });

  it.skipIf(windows)("treats differently cased paths as different folders elsewhere", () => {
    expect(workspaceHash("/tmp/a/Work")).not.toBe(workspaceHash("/tmp/a/work"));
  });
});
