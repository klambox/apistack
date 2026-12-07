import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, type Running } from "../src/server/index.js";

const SAMPLE = join(dirname(fileURLToPath(import.meta.url)), "..", "samples", "petstore-workspace");
let srv: Running;
beforeAll(async () => { srv = await startServer({ workspace: SAMPLE }); });
afterAll(async () => { await srv.close(); });

describe("server", () => {
  it("binds to loopback only", () => {
    expect(srv.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });
  it("reports health and workspace summary", async () => {
    expect(await (await fetch(srv.url + "/api/health")).json()).toEqual({ ok: true });
    const w = await (await fetch(srv.url + "/api/workspace")).json();
    expect(w).toMatchObject({ name: "petstore-sample", flows: 1, problems: [] });
  });
  it("serves the page and refuses writes in P0", async () => {
    expect((await fetch(srv.url + "/")).headers.get("content-type")).toContain("text/html");
    expect((await fetch(srv.url + "/api/workspace", { method: "POST" })).status).toBe(405);
  });
});
