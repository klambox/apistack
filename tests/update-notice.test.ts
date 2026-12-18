import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { compareVersions, releases, releasesSince, toolVersion } from "../src/core/releases.js";
import { announceUpdate, lastVersion, MARKER, olderThanWorkspace, writeMarker } from "../src/core/update-notice.js";
import { loadWorkspace } from "../src/core/workspace.js";
import { SAMPLE } from "./helpers.js";

const BIN = resolve("bin/apistack.mjs");
const workspace = () => { const d = mkdtempSync(join(tmpdir(), "apistack-update-")); writeFileSync(join(d, "apistack.yaml"), "schema_version: 1\nname: w\nenvironments:\n  - { id: dev, name: dev }\n"); return d; };
const items = (ws: string) => (existsSync(join(ws, "inbox")) ? readdirSync(join(ws, "inbox")) : []).map((f) => parse(readFileSync(join(ws, "inbox", f), "utf8")));

describe("release notes", () => {
  it("has a well formed entry for the running version, newest first", () => {
    const all = releases();
    expect(all[0].version).toBe(toolVersion());
    for (const r of all) {
      expect(r.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(r.summary && r.date && typeof r.breaking === "boolean" && r.changes.length > 0).toBeTruthy();
    }
    expect([...all].sort((a, b) => compareVersions(b.version, a.version))).toEqual(all);
    expect(readFileSync("CHANGELOG.md", "utf8")).toContain(`## ${toolVersion()}`);
  });

  it("compares numbers, not text", () => {
    expect(compareVersions("0.10.0", "0.9.9")).toBe(1);
    expect(releasesSince("0.12.0", "0.13.0").map((r) => r.version)).toEqual(["0.13.0"]);
  });

  it("keeps the bundled sample on the current version, so opening it announces nothing", () => {
    expect(lastVersion(SAMPLE)).toBe(toolVersion());
  });
});

describe("announcing an update", () => {
  it("leaves one open item that the workspace accepts, and records the version", () => {
    const ws = workspace();
    expect(announceUpdate(ws, "0.13.0")).toBe(true);
    expect(announceUpdate(ws, "0.13.0")).toBe(false);
    expect(items(ws)).toHaveLength(1);
    expect(items(ws)[0]).toMatchObject({ actor: "system", type: "tool.updated", status: "new", payload: { from: "0.12.0", to: "0.13.0" } });
    expect(loadWorkspace(ws).problems).toEqual([]);
    expect(lastVersion(ws)).toBe("0.13.0");
    expect(existsSync(join(ws, "AGENTS.md"))).toBe(false);   // never created by an update
  });

  it("does not repeat itself when the record is lost", () => {
    const ws = workspace();
    announceUpdate(ws, "0.13.0");
    writeFileSync(join(ws, MARKER), "{}");
    expect(announceUpdate(ws, "0.13.0")).toBe(false);
    expect(items(ws)).toHaveLength(1);
  });

  it("widens an unread item instead of adding a second, and starts a new one after it is closed", () => {
    const ws = workspace();
    announceUpdate(ws, "0.13.0");
    writeMarker(ws, "0.13.0");
    announceUpdate(ws, "99.0.0");
    expect(items(ws)).toHaveLength(1);
    expect(items(ws)[0].payload).toMatchObject({ from: "0.12.0", to: "99.0.0" });
    const file = join(ws, "inbox", readdirSync(join(ws, "inbox"))[0]);
    writeFileSync(file, stringify({ ...items(ws)[0], status: "done" }));
    announceUpdate(ws, "99.0.1");
    expect(items(ws)).toHaveLength(2);
  });

  it("never lowers the record", () => {
    const ws = workspace();
    writeMarker(ws, "99.0.0");
    expect(announceUpdate(ws, "0.13.0")).toBe(false);
    expect(lastVersion(ws)).toBe("99.0.0");
    expect(items(ws)).toHaveLength(0);
    // An older tool cannot migrate, but it can say why the files may look invalid.
    expect(olderThanWorkspace(ws, "0.13.0")).toContain("npx klambox apistack update");
    expect(olderThanWorkspace(ws, "99.0.0")).toBe("");
  });

  it("says in the notice how to update the other machines, and to restart MCP", () => {
    const ws = workspace();
    announceUpdate(ws, "99.0.0");
    const message = (items(ws)[0] as unknown as { message: string }).message;
    expect(message).toContain("`npx klambox apistack update`");
    expect(message).toContain("MCP server");
  });

  it("refreshes only the managed block of AGENTS.md", () => {
    const ws = workspace();
    writeFileSync(join(ws, "AGENTS.md"), "mine\n\n<!-- apistack:begin -->\nold guide\n<!-- apistack:end -->\n\nalso mine\n");
    announceUpdate(ws, "0.13.0");
    const out = readFileSync(join(ws, "AGENTS.md"), "utf8");
    expect(out).not.toContain("old guide");
    expect(out).toContain("tool.updated");
    expect(out.startsWith("mine\n")).toBe(true);
    expect(out).toContain("also mine");
  });

  it("is quiet for a workspace the tool just created, and the CLI says when one is behind", () => {
    const ws = mkdtempSync(join(tmpdir(), "apistack-update-"));
    const run = (args: string[]) => execFileSync(process.execPath, [BIN, ...args], { encoding: "utf8", env: { ...process.env, APISTACK_WORKSPACE: "" } });
    run(["init", join(ws, "w")]);
    expect(announceUpdate(join(ws, "w"))).toBe(false);
    expect(run(["info", "--workspace", join(ws, "w")])).not.toContain("UPDATED since");
    writeMarker(join(ws, "w"), "0.12.0");
    expect(run(["info", "--workspace", join(ws, "w")])).toContain("UPDATED since 0.12.0");
    expect(items(join(ws, "w"))).toHaveLength(0);   // the CLI only reads
    expect(run(["release-notes", "--since", "0.12.0"])).toContain("tool updated");
  });

  it("does not touch the sample", () => {
    const copy = join(mkdtempSync(join(tmpdir(), "apistack-update-")), "s");
    cpSync(SAMPLE, copy, { recursive: true });
    writeMarker(copy, "0.1.0");
    expect(announceUpdate(copy, "0.13.0")).toBe(true);   // a copy is a normal workspace
    expect(announceUpdate(SAMPLE, "99.0.0")).toBe(false);
  });
});
