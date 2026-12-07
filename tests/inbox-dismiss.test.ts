import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { fixture, type Fixture } from "./helpers.js";

let f: Fixture;
beforeAll(async () => { f = await fixture(); });
afterAll(async () => { await f.close(); });
const item = (id: string, status: string) => writeFileSync(join(f.ws, "inbox", `${id}.yaml`), `schema_version: 1\nid: ${id}\ncreated_at: '2026-01-01T00:00:00Z'\nactor: ai\nkind: request\ntype: x\nstatus: ${status}\n`);
const status = (id: string) => parse(readFileSync(join(f.ws, "inbox", `${id}.yaml`), "utf8")).status;

describe("dismiss all in the inbox", () => {
  it("closes every open item as dismissed, leaves finished ones alone, and is a UI-only route", async () => {
    item("a1", "new"); item("a2", "seen"); item("a3", "needs_human"); item("a4", "done");
    const agent = await fetch(f.srv.url + "/api/ui/inbox/dismiss-all", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(agent.status).toBeGreaterThanOrEqual(400);
    expect(status("a1")).toBe("new");
    const r = await f.ui("/api/ui/inbox/dismiss-all", {});
    expect(r.json.dismissed).toBeGreaterThanOrEqual(3);
    expect(["a1", "a2", "a3"].map(status)).toEqual(["dismissed", "dismissed", "dismissed"]);
    expect(status("a4")).toBe("done");
    expect(parse(readFileSync(join(f.ws, "inbox", "a1.yaml"), "utf8")).resolution.by).toBe("human");
    expect(readFileSync(join(f.ws, "audit.log"), "utf8")).toContain("inbox_dismissed_all");
    expect((await f.ui("/api/ui/inbox/dismiss-all", {})).json.dismissed).toBe(0);
  });
});

describe("dismiss all limited to what was shown", () => {
  it("leaves an item that was not listed", async () => {
    item("b1", "new"); item("b2", "new");
    expect((await f.ui("/api/ui/inbox/dismiss-all", { ids: ["b1"] })).json.dismissed).toBe(1);
    expect([status("b1"), status("b2")]).toEqual(["dismissed", "new"]);
    expect((await f.ui("/api/ui/inbox/dismiss-all", { ids: "b2" })).status).toBe(400);
  });
});
