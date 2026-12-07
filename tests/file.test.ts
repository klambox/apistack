import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { send, summarize } from "../src/core/runner.js";
import type { Endpoint } from "../src/core/types.js";

let url = "";
const server = createServer((req, res) => {
  if (req.url === "/file") { res.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'attachment; filename="a b.pdf"' }); return res.end(Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff, 0x00, 0x9c])); }
  res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}');
});
beforeAll(() => new Promise<void>((r) => server.listen(0, "127.0.0.1", () => { url = `http://127.0.0.1:${(server.address() as { port: number }).port}`; r(); })));
afterAll(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));

const ep = { id: "x", method: "GET", path: "/x", requires_human: true } as Endpoint;
const base = { id: "1", at: "", actor: "human" as const, collection: "c", endpoint: "x", env: "dev" };

it("keeps a non-text response as exact bytes and describes it without exposing them", async () => {
  const raw = await send(fetch, "GET", `${url}/file`, {});
  expect([...(raw.bytes ?? [])]).toEqual([0x25, 0x50, 0x44, 0x46, 0xff, 0x00, 0x9c]);
  const r = summarize(base, ep, { method: "GET", url: `${url}/file` }, raw, []);
  expect(r.file).toMatchObject({ content_type: "application/pdf", size: 7 });
  expect(String(r.body)).toContain("[file: application/pdf, 7 bytes");
  expect(JSON.stringify(r)).not.toContain("bytes\":");
});

it("still reads JSON as before", async () => {
  const raw = await send(fetch, "GET", `${url}/json`, {});
  expect(raw.bytes).toBeUndefined();
  expect(summarize(base, ep, { method: "GET", url }, raw, []).body).toEqual({ ok: true });
});

it("prunes run history to the newest files", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readdirSync, utimesSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { Service } = await import("../src/core/service.js");
  const root = mkdtempSync(join(tmpdir(), "apistack-runs-"));
  writeFileSync(join(root, "apistack.yaml"), "schema_version: 1\nname: t\n", "utf8");
  mkdirSync(join(root, "runs"));
  for (let i = 0; i < 10; i++) { const f = join(root, "runs", `r${i}.json`); writeFileSync(f, "{}"); utimesSync(f, 1000 + i, 1000 + i); }
  const svc = new Service({ workspaceRoot: root } as never);
  expect(svc.pruneRuns(4, true)).toBe(6);
  expect(readdirSync(join(root, "runs")).sort()).toEqual(["r6.json", "r7.json", "r8.json", "r9.json"]);
});
