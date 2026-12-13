import { describe, expect, it } from "vitest";
// @ts-expect-error a browser module with no types
import { logDays, logLine } from "../web/js/recent-log.js";

const at = (d: number, h = 12) => new Date(2026, 11, d, h).toISOString();

describe("the change log", () => {
  it("opens endpoints and payloads, by name when there is one", () => {
    const p = logLine({ at: at(12), kind: "payload", action: "added", by: "agent", collection: "shop", endpoint: "orders.create", id: "small-1a", name: "Small order" });
    expect([p.title, p.sub, p.who]).toEqual(["Small order", "payload · shop · orders.create", "AI"]);
    expect(p.open).toEqual({ collection: "shop", endpoint: "orders.create", payload: "small-1a" });
    expect(logLine({ at: at(12), kind: "endpoint", action: "changed", by: "human", collection: "shop", endpoint: "orders.list" }).open).toEqual({ collection: "shop", endpoint: "orders.list" });
  });

  it("does not open what was deleted or has no page of its own", () => {
    expect(logLine({ at: at(12), kind: "endpoint", action: "deleted", by: "human", collection: "shop", endpoint: "orders.list" }).open).toBeNull();
    const file = logLine({ at: at(12), kind: "endpoint", action: "changed", by: "outside the tool", collection: "shop", file: "collections/shop/endpoints/broken.yaml" });
    expect([file.title, file.open]).toEqual(["collections/shop/endpoints/broken.yaml", null]);
  });

  it("groups by day", () => {
    const c = (d: number, h?: number) => ({ at: at(d, h), kind: "folder", action: "added", by: "human", collection: "shop", id: "orders" });
    expect(logDays([c(12, 14), c(12, 9), c(11), c(2)], new Date(2026, 11, 12, 15)).map((g: { label: string; lines: unknown[] }) => `${g.label} ${g.lines.length}`)).toEqual(["Today 2", "Yesterday 1", "2 Dec 1"]);
  });
});
