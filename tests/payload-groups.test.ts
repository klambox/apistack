import { describe, expect, it } from "vitest";
// @ts-expect-error a browser module with no types
import { groupChips } from "../web/js/payload-groups.js";

const now = new Date(2026, 11, 12, 15);   // a Saturday
let n = 0;
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();
const run = (when: string, kind = "history", status = 201) => ({ id: `c${++n}`, kind, uses: [when], last_run: { at: when, status } });
const many = (count: number, y: number, m: number, d: number) => Array.from({ length: count }, () => run(at(y, m, d)));
const shape = (groups: { label: string; items: unknown[] }[]) => groups.map((g) => `${g.label} ${g.items.length}`);
const example = { id: "e", kind: "example", uses: [] };
const unrun = { id: "u", kind: "saved", uses: [], updated_at: at(2026, 12, 12) };

describe("grouping by date", () => {
  it("names today, yesterday and this week, keeps examples first and what never ran last", () => {
    const chips = [run(at(2026, 12, 12)), run(at(2026, 12, 11)), run(at(2026, 12, 10)), run(at(2026, 12, 6)), run(at(2026, 12, 5)), unrun, example];
    expect(shape(groupChips(chips, "date", now))).toEqual(["Examples 1", "Today 1", "Yesterday 1", "This week 2", "5 Dec 1", "User, not run yet 1"]);
  });

  it("cuts older ones into periods of twenty without splitting a day", () => {
    const chips = [...many(15, 2026, 12, 3), ...many(8, 2026, 11, 20), ...many(6, 2026, 10, 1)];
    expect(shape(groupChips(chips, "date", now))).toEqual(["20 Nov – 3 Dec 23", "1 Oct 6"]);
  });

  it("joins a small tail to the period before it, but never across a year", () => {
    expect(shape(groupChips([...many(20, 2026, 11, 3), ...many(4, 2026, 10, 1)], "date", now))).toEqual(["1 Oct – 3 Nov 24"]);
    expect(shape(groupChips([...many(20, 2026, 11, 3), ...many(2, 2025, 10, 1)], "date", now))).toEqual(["3 Nov 20", "1 Oct 2025 2"]);
  });

  it("mixes saved and history newest first, and puts Play runs after them", () => {
    const chips = [run(at(2026, 12, 12, 9), "execute"), run(at(2026, 12, 12, 8), "saved"), run(at(2026, 12, 12, 10)), run(at(2026, 12, 12, 7))];
    expect(groupChips(chips, "date", now)[0].items.map((c: { kind: string }) => c.kind)).toEqual(["history", "saved", "history", "execute"]);
  });
});

describe("the other groupings", () => {
  const chips = [run(at(2026, 12, 1), "saved", 400), run(at(2026, 12, 9), "history", 201), run(at(2026, 12, 2), "history", 500), run(at(2026, 12, 3), "history", 0), unrun, example];

  it("by type, newest first", () => {
    expect(shape(groupChips(chips, "type", now))).toEqual(["Examples 1", "User 2", "History 3"]);
  });

  it("by what the last run answered", () => {
    expect(shape(groupChips(chips, "status", now))).toEqual(["2xx 1", "4xx 1", "5xx 1", "No answer 1", "Never run 2"]);
  });

  it("not at all: the list as it came", () => {
    expect(groupChips(chips, "none", now)).toEqual([{ label: "", items: chips }]);
    expect(groupChips([], "none", now)).toEqual([]);
  });
});
