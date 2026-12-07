import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertWorkspaceOutsideRepo } from "../src/core/guard.js";

describe("workspace guard", () => {
  const repo = mkdtempSync(join(tmpdir(), "apistack-repo-"));
  mkdirSync(join(repo, "samples", "demo"), { recursive: true });
  mkdirSync(join(repo, "mine"), { recursive: true });
  const outside = mkdtempSync(join(tmpdir(), "apistack-ws-"));

  it("accepts a folder outside the repo", () => {
    expect(() => assertWorkspaceOutsideRepo(outside, repo)).not.toThrow();
  });
  it("rejects a folder inside the repo", () => {
    expect(() => assertWorkspaceOutsideRepo(join(repo, "mine"), repo)).toThrow(/inside the engine repository/);
    expect(() => assertWorkspaceOutsideRepo(repo, repo)).toThrow();
  });
  it("allows the bundled sample", () => {
    expect(() => assertWorkspaceOutsideRepo(join(repo, "samples", "demo"), repo)).not.toThrow();
  });
});
