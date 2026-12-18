import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MemorySecretStore } from "../src/core/secrets.js";
import { startServer, type Running } from "../src/server/index.js";

export const SAMPLE = join(dirname(fileURLToPath(import.meta.url)), "..", "samples", "petstore-workspace");
export const TOKEN_VALUE = "tok-SECRET-123456";
export const PASSWORD = "hunter2-pass";

export interface Upstream { url: string; hits: { method: string; path: string; auth?: string; body: string }[]; petBody: () => unknown; setPetBody(v: unknown): void; close(): Promise<void> }

/** A fake pet shop API with a login endpoint, so nothing real is ever called. */
export function startUpstream(): Promise<Upstream> {
  const hits: Upstream["hits"] = [];
  let petBody: unknown = { id: 7, name: "Rex" };
  const s: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const path = req.url ?? "";
      hits.push({ method: req.method ?? "", path, auth: req.headers.authorization, body });
      const json = (code: number, v: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
      if (req.method === "POST" && path === "/v1/auth/login") {
        const b = JSON.parse(body || "{}");
        return b.username === "alice" && b.password === PASSWORD ? json(200, { access_token: TOKEN_VALUE, expires_in: 3600 }) : json(401, { error: "bad credentials" });
      }
      if (req.headers.authorization !== `Bearer ${TOKEN_VALUE}`) return json(401, { error: "unauthorized" });
      if (req.method === "GET" && path.startsWith("/v1/pets?")) return json(200, [{ id: 1, name: "Rex", token: "leak-me-999", note: `echo ${req.headers.authorization}` }]);
      if (req.method === "GET" && path === "/v1/pets/7") return json(200, petBody);
      if (req.method === "POST" && path === "/v1/pets") return json(201, { id: 7 });
      if (req.method === "DELETE" && path === "/v1/pets/7") { res.writeHead(204); return res.end(); }
      return json(404, { error: "nope" });
    });
  });
  return new Promise((resolve) => s.listen(0, "127.0.0.1", () => {
    const port = (s.address() as { port: number }).port;
    resolve({ url: `http://127.0.0.1:${port}`, hits, petBody: () => petBody, setPetBody: (v) => { petBody = v; }, close: () => new Promise((r) => { s.close(() => r()); s.closeAllConnections(); }) });
  }));
}

export interface Fixture { ws: string; up: Upstream; srv: Running; secrets: MemorySecretStore; ui(path: string, body?: unknown): Promise<{ status: number; json: any }>; agent(path: string, body?: unknown): Promise<{ status: number; json: any }>; close(): Promise<void> }

export async function fixture(): Promise<Fixture> {
  // Per-user settings go to a throwaway folder, never the real home.
  process.env.APISTACK_CONFIG_DIR = mkdtempSync(join(tmpdir(), "apistack-cfg-"));
  const ws = mkdtempSync(join(tmpdir(), "apistack-it-"));
  cpSync(SAMPLE, ws, { recursive: true });
  const up = await startUpstream();
  const col = join(ws, "apistack.yaml");
  writeFileSync(col, readFileSync(col, "utf8").replace(/https:\/\/[a-z.]*petstore\.example/g, up.url));
  const secrets = new MemorySecretStore();
  const srv = await startServer({ workspace: ws, secrets });
  const call = (token: boolean) => async (path: string, body?: unknown) => {
    const go = () => fetch(srv.url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(token ? { "x-apistack-token": srv.uiToken } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    // A test that keeps this process busy (hundreds of synchronous file writes) for longer than the server's keep-alive timeout makes the
    // next request reuse a socket the server has closed: ECONNRESET before the request reached it. Seen on slow Windows runners. Once more
    // on a fresh socket is the same request, not a second one.
    const res = await go().catch((e: Error & { cause?: { code?: string } }) => { if (e.cause?.code === "ECONNRESET" || e.cause?.code === "UND_ERR_SOCKET") return go(); throw e; });
    return { status: res.status, json: await res.json() };
  };
  return { ws, up, srv, secrets, ui: call(true), agent: call(false), close: async () => { await srv.close(); await up.close(); } };
}
