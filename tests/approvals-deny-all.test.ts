import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, PASSWORD, type Fixture } from "./helpers.js";

let f: Fixture;
beforeAll(async () => {
  f = await fixture();
  await f.ui("/api/ui/login", { collection: "petstore", profile: "shop-user", env: "dev", fields: { username: "alice", password: PASSWORD } });
}, 30_000);
afterAll(async () => { await f.close(); });
const ask = async () => (await f.agent("/api/agent/run", { collection: "petstore", endpoint: "pets.create", env: "dev", input: { body: { name: "Rex" } } })).json.approval_id as string;
const statusOf = async (id: string) => (await f.ui("/api/ui/approvals?all=1")).json.find((a: { id: string }) => a.id === id)?.status;

describe("deny all waiting requests", () => {
  it("denies only the listed ones, sends nothing, counts the ones it could not, and is a UI-only route", async () => {
    const [a, b, c] = [await ask(), await ask(), await ask()];
    const before = f.up.hits.length;
    expect((await f.agent("/api/ui/approvals/deny-all", { ids: [a] })).status).toBeGreaterThanOrEqual(400);
    expect(await statusOf(a)).toBe("pending");
    await f.ui("/api/ui/approvals/deny", { id: b });
    const r = await f.ui("/api/ui/approvals/deny-all", { ids: [a, b, a, "no-such-id"] });
    expect(r.json).toEqual({ denied: 1, skipped: 2 });
    expect([await statusOf(a), await statusOf(b), await statusOf(c)]).toEqual(["denied", "denied", "pending"]);
    expect(f.up.hits.length).toBe(before);
    expect(readFileSync(join(f.ws, "audit.log"), "utf8")).toContain("approvals_denied_all");
    expect((await f.ui("/api/ui/approvals/deny-all", {})).status).toBe(400);
  });
});
