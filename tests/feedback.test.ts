import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadWorkspace } from "../src/core/workspace.js";
import { fixture, PASSWORD, TOKEN_VALUE, type Fixture } from "./helpers.js";

let f: Fixture;
beforeEach(async () => { f = await fixture(); });
afterEach(async () => { await f.close(); });

const note = (over: Record<string, unknown> = {}) => ({ title: "Save fails", kind: "bug", body: "## What I did\n\nPressed save.", ...over });
const list = async () => (await f.ui("/api/ui/feedback")).json as { notes: { id: string; title: string; body: string; kind: string; tool?: string }[] };

describe("feedback", () => {
  it("is written by the agent with the system recorded by the server, and leaves the workspace valid", async () => {
    const r = await f.agent("/api/agent/feedback", note({ id: "../../evil" }));
    expect(r.status).toBe(200);
    expect(r.json.file).toMatch(/^feedback\/\d{8}-\d{6}-[0-9a-f]{4}\.md$/);
    const text = readFileSync(join(f.ws, r.json.file), "utf8");
    expect(text).toContain("tool: ");
    expect(text).toContain("node: v");
    expect((await list()).notes[0]).toMatchObject({ title: "Save fails", kind: "bug" });
    expect(loadWorkspace(f.ws).problems).toEqual([]);
  });

  it("refuses a credential and bad input", async () => {
    for (const bad of [note({ body: "token: abcdef123456" }), note({ kind: "rant" }), note({ title: "" }), note({ body: "x".repeat(20_001) })])
      expect((await f.agent("/api/agent/feedback", bad)).status).not.toBe(200);
    expect((await list()).notes).toEqual([]);
  });

  it("masks environment addresses and credentials in a file written directly", async () => {
    const env = loadWorkspace(f.ws).meta.environments.find((e) => e.url)!;
    mkdirSync(join(f.ws, "feedback"), { recursive: true });
    writeFileSync(join(f.ws, "feedback", "manual.md"), `# Call to ${env.url}/pets fails\n\npassword=hunter2hunter2\nAuthorization: Bearer abcdefgh12345678\n`);
    const n = (await list()).notes[0];
    expect(n.title).toBe(`Call to <env:${env.id}>/pets fails`);
    expect(n.body).not.toContain("hunter2");
    expect(n.body).not.toContain("abcdefgh12345678");
    expect(n.kind).toBe("note");
  });

  it("masks a stored login", async () => {
    expect((await f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PASSWORD } })).status).toBe(200);
    mkdirSync(join(f.ws, "feedback"), { recursive: true });
    writeFileSync(join(f.ws, "feedback", "leak.md"), `The server echoed ${TOKEN_VALUE} back.\n`);
    expect((await list()).notes[0].body).not.toContain(TOKEN_VALUE);
  });

  it("lets the person write and edit notes, keeping their text and what the file recorded", async () => {
    const save = (body: unknown) => f.ui("/api/ui/feedback/save", body);
    const r = await save({ title: "Mine", kind: "idea", body: "Keep   my text as typed." });
    expect(r.status).toBe(200);
    const source = async (id: string) => (await f.ui(`/api/ui/feedback/source?id=${id}`)).json as { title: string; body: string; hash: string };
    const first = await source(r.json.id);
    expect(first.body).toBe("Keep   my text as typed.");
    const created = (await list()).notes[0] as { created_at?: string };

    expect((await save({ id: r.json.id, base_hash: first.hash, title: "Mine, edited", kind: "bug", body: "New text." })).status).toBe(200);
    expect((await list()).notes[0]).toMatchObject({ title: "Mine, edited", kind: "bug", body: "New text.", created_at: created.created_at });

    // made from the old copy: refused, nothing changes
    const stale = await save({ id: r.json.id, base_hash: first.hash, title: "Late", kind: "bug", body: "Late." });
    expect(JSON.stringify(stale.json)).toContain("changed on disk");
    expect((await source(r.json.id)).title).toBe("Mine, edited");
    expect((await save({ id: "../apistack", base_hash: "x", title: "t", kind: "bug", body: "b" })).status).not.toBe(200);
    expect((await f.agent("/api/ui/feedback/save", { title: "t", kind: "bug", body: "b" })).status).toBe(401);
  });

  it("ignores links, deletes into .trash only what is listed, and only for the person", async () => {
    await f.agent("/api/agent/feedback", note());
    if (process.platform !== "win32") symlinkSync(join(f.ws, "apistack.yaml"), join(f.ws, "feedback", "link.md"));
    const notes = (await list()).notes;
    expect(notes).toHaveLength(1);
    const r = await f.ui("/api/ui/feedback/delete", { ids: [notes[0].id, "../apistack", "link"] });
    expect(r.json.deleted).toBe(1);
    expect(existsSync(join(f.ws, "apistack.yaml"))).toBe(true);
    expect(readdirSync(join(f.ws, ".trash", "feedback"))).toHaveLength(1);
    expect((await f.agent("/api/ui/feedback/delete", { ids: [] })).status).toBe(401);
  });
});
