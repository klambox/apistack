import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error a browser module with no types
import { dayOf, filterChips, inRange, pinHit, shortDate, spanOf, usedDays } from "../web/js/payload-days.js";

// Days are the person's own. A zone ahead of UTC is where getting that wrong shows: an evening run lands on the next day.
let zone: string | undefined;
beforeAll(() => { zone = process.env.TZ; process.env.TZ = "Asia/Ho_Chi_Minh"; });
afterAll(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

describe("days", () => {
  it("files a time under the local day, and writes it one way", () => {
    expect(dayOf("2026-12-12T18:00:00.000Z")).toBe("2026-12-13");
    expect(dayOf("2026-12-12T16:59:00.000Z")).toBe("2026-12-12");
    expect(shortDate(new Date(2026, 8, 3))).toBe("3 Sep");
  });

  it("turns a range into its first and last day", () => {
    const now = new Date(2026, 11, 12, 10);
    expect(spanOf(null, now)).toBeNull();
    expect(spanOf({ last: 1 }, now)).toEqual(["2026-12-12", "2026-12-12"]);
    expect(spanOf({ last: 7 }, now)).toEqual(["2026-12-06", "2026-12-12"]);
    expect(spanOf({ from: "2026-01-01", to: "2026-01-02" }, now)).toEqual(["2026-01-01", "2026-01-02"]);
  });
});

describe("what a day lets through", () => {
  const chips = [
    { id: "saved", content: "a", uses: ["2026-12-10T03:00:00Z", "2026-12-01T03:00:00Z"] },
    { id: "history", content: "a", uses: ["2026-12-01T03:00:00Z"] },
    { id: "other", content: "b", uses: ["2026-12-10T04:00:00Z"] },
    { id: "never", content: "c", uses: [] },
  ];
  const ids = (list: { id: string }[]) => list.map((c) => c.id);

  it("counts one content once a day", () => {
    const days = usedDays(chips);
    expect(days.get("2026-12-10").size).toBe(2);
    expect(days.get("2026-12-01").size).toBe(1);
  });

  it("keeps both chips of a content sent in the range, and nothing that never ran", () => {
    expect(ids(inRange(chips, { from: "2026-12-10", to: "2026-12-10" }))).toEqual(["saved", "history", "other"]);
    expect(ids(inRange(chips, { from: "2026-12-01", to: "2026-12-01" }))).toEqual(["saved", "history"]);
    expect(ids(inRange(chips, null))).toEqual(["saved", "history", "other", "never"]);
  });
});

describe("what a number counts", () => {
  const chips = [
    { name: "Small order", content: "a", uses: ["2026-12-10T03:00:00Z"] },
    { name: "Big order", content: "b", uses: ["2026-12-01T03:00:00Z"] },
  ];
  const count = (range: object | null, term: string, hit = false) => filterChips(chips, { range, term, fold: (s: string) => s.toLowerCase(), endpointHit: () => hit }).length;

  it("follows the days and the search, together", () => {
    const day = { from: "2026-12-10", to: "2026-12-10" };
    expect(count(null, "")).toBe(2);
    expect(count(day, "")).toBe(1);
    expect(count(null, "big")).toBe(1);
    expect(count(day, "big")).toBe(0);
    expect(count({ from: "2026-11-01", to: "2026-11-02" }, "")).toBe(0);
  });

  it("keeps every chip of an endpoint the search matched itself", () => {
    expect(count(null, "orders.create", true)).toBe(2);
  });
});

describe("the line a pinned watch is on", () => {
  const text = JSON.stringify({ body: { first: "x", quantity: 1, orderId: 7, id: 999 } }, null, 2);
  const at = (pins: object[], t = text) => pinHit(t, pins)?.text;

  it("is the field of that name, never a field that only holds the same value", () => {
    expect(at([{ name: "id", endpoint: "items.create" }])).toBe('"id": 999');
    expect(at([{ name: "id", endpoint: "items.create" }], JSON.stringify({ quantity: 1 }, null, 2))).toBeUndefined();
  });

  it("takes xxxId for the id of an endpoint of that name, after the plain name", () => {
    const noId = JSON.stringify({ body: { userId: 2, orderId: 7 } }, null, 2);
    expect(at([{ name: "id", endpoint: "orders.create" }], noId)).toBe('"orderId": 7');
    expect(at([{ name: "id", endpoint: "items.create" }], noId)).toBeUndefined();
    expect(at([{ name: "id", endpoint: "orders.create" }])).toBe('"id": 999');
  });

  it("goes to the next pin when one is not there", () => {
    expect(at([{ name: "gone", endpoint: "a" }, { name: "first", endpoint: "a" }])).toBe('"first": "x"');
    expect(at([{ name: null, endpoint: "a" }])).toBeUndefined();
  });
});
