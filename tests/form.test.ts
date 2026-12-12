import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, PASSWORD, type Fixture } from "./helpers.js";
import { formKind, resolveRequest, snapshotHash } from "../src/core/runner.js";
import { loadWorkspace } from "../src/core/workspace.js";

/** A fake API that records exactly what arrived: content-type and the raw body. */
let seen: { path: string; type: string; body: string }[] = [];
let srv: Server; let base = "";
let f: Fixture;

const endpoint = (id: string, path: string, type: string, extra = "") => `schema_version: 1
id: ${id}
method: POST
path: ${path}
summary: form test
safety: write
requires_human: true
auth: { none: true }
request:
  body:
    content_type: ${type}
    schema: { type: object, required: [Username, Password], properties: { Username: { type: string }, Password: { type: string, format: password }${extra} } }
responses:
  "200": { description: ok, schema: { type: object } }
status: verified
`;

beforeAll(async () => {
  f = await fixture();
  srv = createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c));
    req.on("end", () => { seen.push({ path: req.url ?? "", type: String(req.headers["content-type"] ?? ""), body }); res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}'); });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const dir = join(f.ws, "collections", "petstore", "endpoints");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "forms.multipart.yaml"), endpoint("forms.multipart", "/form/multipart", "multipart/form-data", ", pin: { type: string, format: password }"));
  writeFileSync(join(dir, "forms.urlencoded.yaml"), endpoint("forms.urlencoded", "/form/urlencoded", "application/x-www-form-urlencoded"));
  const col = join(f.ws, "apistack.yaml");
  writeFileSync(col, readFileSync(col, "utf8").replace(f.up.url, base));
});
afterAll(async () => { await f.close(); await new Promise((r) => { srv.close(() => r(null)); srv.closeAllConnections(); }); });

const ui = (endpoint: string, body: unknown) => f.ui("/api/ui/run", { collection: "petstore", endpoint, env: "dev", input: { body } });
// history/ is left out on purpose: it keeps requests exactly as sent (and is kept out of git, and from AI clients).
const everythingOnDisk = (skip = "history") => {
  const out: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) { if (p !== join(f.ws, skip)) walk(p); } else out.push(readFileSync(p, "utf8")); } };
  walk(f.ws);
  return out.join("\n");
};

describe("form bodies", () => {
  it("sends multipart with a boundary and the right fields", async () => {
    seen = [];
    const r = await ui("forms.multipart", { Username: "alice", Password: PASSWORD });
    expect(r.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0].type).toMatch(/^multipart\/form-data; boundary=\S+/);
    expect(seen[0].body).toContain('name="Username"\r\n\r\nalice');
    expect(seen[0].body).toContain(`name="Password"\r\n\r\n${PASSWORD}`);
  });

  it("sends urlencoded as a=1&b=2", async () => {
    seen = [];
    await ui("forms.urlencoded", { a: 1, b: "2" });
    expect(seen[0].type).toBe("application/x-www-form-urlencoded");
    expect(seen[0].body).toBe("a=1&b=2");
  });

  it("leaves JSON alone", async () => {
    seen = [];
    const w = loadWorkspace(f.ws);
    const c = w.collections[0]; const ep = c.endpoints.find((e) => e.id === "pets.create")!;
    const req = resolveRequest(c.meta, ep, w.meta.environments[0], { body: { name: "Rex" } });
    expect(req.headers["content-type"]).toBe("application/json");
    expect(req.body).toBe('{"name":"Rex"}');
    expect(req.form).toBeUndefined();
  });

  it("recognises the content types with parameters", () => {
    expect(formKind("multipart/form-data; boundary=x")).toBe("multipart");
    expect(formKind("Application/X-WWW-Form-Urlencoded; charset=utf-8")).toBe("urlencoded");
    expect(formKind("application/json")).toBeUndefined();
  });

  it("refuses nested values, which a flat form cannot carry", async () => {
    const r = await ui("forms.multipart", { Username: { a: 1 } });
    expect(r.status).toBeGreaterThanOrEqual(400);
  });

  it("keeps passwords out of run records, observed data and the audit log, and only history has what was sent", async () => {
    const secret = "S3cretFormValue-42", pin = "PIN-778899";
    seen = [];
    await ui("forms.multipart", { Username: "alice", Password: secret, pin });
    const last = await f.ui("/api/ui/last-run?collection=petstore&id=forms.multipart&env=dev");
    expect(last.json.input.body).toMatchObject({ Password: secret, pin });   // the person's own "Last run" is what they sent
    const disk = everythingOnDisk();
    expect(disk).not.toContain(secret);
    expect(disk).not.toContain(pin);
    expect(disk).not.toContain(PASSWORD);
    expect(everythingOnDisk("runs")).toContain(secret);
    expect(seen[0].body).toContain(secret); // it was really sent
  });

  it("refuses an agent that sends a schema-declared secret under any name", async () => {
    const r = await f.agent("/api/agent/run", { collection: "petstore", endpoint: "forms.multipart", env: "dev", input: { body: { Username: "alice", pin: "1234567" } } });
    expect(r.json.status).toBe("refused");
    const r2 = await f.agent("/api/agent/run", { collection: "petstore", endpoint: "forms.multipart", env: "dev", input: { body: { Username: "alice", Password: "x1y2z3w4" } } });
    expect(r2.json.status).toBe("refused");
  });

  it("shows an approval of a form body with the secret masked", async () => {
    const r = await f.agent("/api/agent/run", { collection: "petstore", endpoint: "forms.urlencoded", env: "dev", input: { body: { Username: "alice" } } });
    expect(r.json.status).toBe("pending_approval");
    const v = await f.ui("/api/ui/approvals");
    const mine = (v.json.approvals ?? v.json).find((a: { id: string }) => a.id === r.json.approval_id);
    expect(mine.body).toEqual({ Username: "alice" });
    expect(mine.headers["content-type"]).toBe("application/x-www-form-urlencoded");
  });

  it("gives the same approval hash for the same fields in the same order, with no boundary in it", () => {
    const w = loadWorkspace(f.ws);
    const c = w.collections[0]; const ep = c.endpoints.find((e) => e.id === "forms.multipart")!; const env = w.meta.environments[0];
    const a = resolveRequest(c.meta, ep, env, { body: { Username: "alice", Password: "p" } });
    const b = resolveRequest(c.meta, ep, env, { body: { Username: "alice", Password: "p" } });
    expect(snapshotHash("petstore", ep, "dev", a)).toBe(snapshotHash("petstore", ep, "dev", b));
    expect(JSON.stringify(a)).not.toMatch(/boundary|----/);
    const other = resolveRequest(c.meta, ep, env, { body: { Username: "alice", Password: "q" } });
    expect(snapshotHash("petstore", ep, "dev", other)).not.toBe(snapshotHash("petstore", ep, "dev", a));
  });

  it("hashes a JSON request exactly as 0.1.x did, so an approval pending across an update stays valid", () => {
    const w = loadWorkspace(f.ws);
    const c = w.collections[0]; const ep = c.endpoints.find((e) => e.id === "pets.create")!; const env = w.meta.environments[0];
    const req = resolveRequest(c.meta, ep, env, { body: { name: "Rex" } });
    const sorted = Object.fromEntries(Object.entries(req.headers).sort(([a], [b]) => a.localeCompare(b)));
    const old = JSON.stringify({
      collection: "petstore", endpoint: ep.id, method: req.method, url: req.url, headers: sorted,
      body: req.body ?? null, env: "dev", profile: req.profile ?? null,
      contract: { path: ep.path, requires_human: ep.requires_human, safety: ep.safety ?? null },
    });
    expect(snapshotHash("petstore", ep, "dev", req)).toBe(createHash("sha256").update(old).digest("hex"));
  });
});
