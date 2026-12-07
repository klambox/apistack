import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, type Fixture } from "./helpers.js";

let f: Fixture; let srv: Server; let answer = "";
const EP = (id: string) => `schema_version: 1\nid: ${id}\nmethod: GET\npath: /${id}\nrequires_human: false\nsafety: read\nauth: { none: true }\nresponses:\n  "200": { description: ok }\n`;
const PRETTY = '{\n  "a": 1.0,\n    "b": [1,  2],\n  "name": "Rex"\n}\n';

beforeAll(async () => {
  f = await fixture();
  srv = createServer((req, res) => { req.resume(); req.on("end", () => { res.writeHead(200, { "content-type": "application/json" }); res.end(answer); }); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const col = join(f.ws, "apistack.yaml");
  writeFileSync(col, readFileSync(col, "utf8").replace(f.up.url, base));
  const dir = join(f.ws, "collections", "petstore", "endpoints");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "raw.one.yaml"), EP("raw.one"));
});
afterAll(async () => { await f.close(); await new Promise((r) => { srv.close(() => r(null)); srv.closeAllConnections(); }); });

const human = () => f.ui("/api/ui/run", { collection: "petstore", endpoint: "raw.one", env: "dev", input: {} });
const runFiles = () => { const d = join(f.ws, "runs"); return existsSync(d) ? readdirSync(d).map((n) => readFileSync(join(d, n), "utf8")).join("\n") : ""; };

describe("the response is shown as the server sent it", () => {
  it("gives the person the exact text, spacing and number spelling included", async () => {
    answer = PRETTY;
    const r = await human();
    expect(r.status).toBe(200);
    expect(r.json.text).toBe(PRETTY);
    expect(r.json.body).toEqual({ a: 1, b: [1, 2], name: "Rex" });   // the parsed, checked copy is unchanged
  });
  it("keeps the exact text out of runs/ (the agent-readable copy)", async () => {
    answer = '{ "marker":   "unique-spacing-marker" }';
    await human();
    expect(runFiles()).not.toContain("unique-spacing-marker\" }");   // the stored copy is re-serialised, not the original text
    expect(runFiles()).toContain("unique-spacing-marker");
    expect(runFiles()).not.toContain('"text"');
  });
  it("does not offer the exact text when something was masked", async () => {
    answer = '{ "ok": true,   "access_token": "abc-secret-123456" }';
    const r = await human();
    expect(r.json.text).toBeUndefined();
    expect(JSON.stringify(r.json)).not.toContain("abc-secret-123456");
  });
  it("does not give the agent the text field", async () => {
    answer = PRETTY;
    const r = await f.agent("/api/agent/run", { collection: "petstore", endpoint: "raw.one", env: "dev", input: {} });
    expect(r.json.status).toBe("done");
    expect(r.json.run.text).toBeUndefined();
  });
  it("truncates a long response from the original text, not a re-serialised copy", async () => {
    answer = '{\n  "items": [' + Array.from({ length: 3000 }, (_, i) => `{ "id": ${i} }`).join(",\n    ") + "]\n}";
    const r = await human();
    expect(r.json.truncated).toBe(true);
    expect(r.json.body.startsWith('{\n  "items": [{ "id": 0 },\n    { "id": 1 }')).toBe(true);
    expect(r.json.text).toBeUndefined();
  });
});
