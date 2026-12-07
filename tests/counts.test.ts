import { describe, expect, it } from "vitest";
// @ts-expect-error a browser module with no types
import { counts, countTip } from "../web/js/counts.js";

const eps = [
  { id: "a", folder: "" }, { id: "b", folder: "orders" }, { id: "c", folder: "orders" },
  { id: "d", folder: "orders/refunds" }, { id: "e", folder: "auth" },
];
const held = (m: Record<string, number>) => (id: string) => m[id] ?? 0;

describe("sidebar counter", () => {
  it("history: an endpoint shows its held runs and a folder the total below it, at any depth", () => {
    const r = counts(eps, held({ a: 2, c: 1, d: 4 }), "history");
    expect(Object.fromEntries(r.endpoint)).toEqual({ a: 2, c: 1, d: 4 });
    expect(Object.fromEntries(r.folder)).toEqual({ orders: 5, "orders/refunds": 4 });
  });
  it("items: a folder shows the endpoints inside it, subfolders included, and endpoints show nothing", () => {
    const r = counts(eps, held({ a: 9 }), "items");
    expect(Object.fromEntries(r.folder)).toEqual({ orders: 3, "orders/refunds": 1, auth: 1 });
    expect(r.endpoint.size).toBe(0);
  });
  it("leaves zero out in both modes, and the tooltip names the meaning", () => {
    expect(counts(eps, held({}), "history").folder.size).toBe(0);
    expect(countTip("folder", "history", 5)).toBe("5 held run results in this folder, including its subfolders");
    expect(countTip("endpoint", "history", 1)).toBe("1 held run result of this endpoint (all environments)");
    expect(countTip("folder", "items", 1)).toBe("1 endpoint in this folder, including its subfolders");
  });
});
