import { describe, expect, it } from "vitest";
// @ts-expect-error a browser module with no types
import { prettyLoose } from "../web/js/prettyjson.js";

describe("prettyLoose", () => {
  it("matches JSON.stringify(…, null, 2) for valid JSON", () => {
    for (const v of [{ a: 1, b: [1, 2, { c: "x" }], d: {}, e: [], f: null, g: true, h: "a, b: {c}" }, [1, [2, [3]]], { s: 'quote " and \\ slash', n: -1.5e3 }]) {
      expect(prettyLoose(JSON.stringify(v))).toBe(JSON.stringify(v, null, 2));
    }
  });
  it("formats text that was cut off, including inside a string", () => {
    const cut = '{"hierarchy_info":{"well_id":"7f08","country":"Lower 48","list":[1,2,{"k":"va';
    expect(prettyLoose(cut)).toBe('{\n  "hierarchy_info": {\n    "well_id": "7f08",\n    "country": "Lower 48",\n    "list": [\n      1,\n      2,\n      {\n        "k": "va');
  });
  it("keeps brackets, commas and colons inside strings alone", () => {
    expect(prettyLoose('{"a":"x,y:{z}[w]"}')).toBe('{\n  "a": "x,y:{z}[w]"\n}');
  });
  it("keeps number text as written, so big numbers are not rounded", () => {
    expect(prettyLoose('{"id":12345678901234567890}')).toContain("12345678901234567890");
  });
  it("is idempotent on its own output", () => {
    const once = prettyLoose('{"a":[1,{"b":2}],"c":"d"}');
    expect(prettyLoose(once)).toBe(once);
  });
  it("refuses text that is not an object or array", () => {
    expect(prettyLoose("plain text")).toBeNull();
    expect(prettyLoose("")).toBeNull();
    expect(prettyLoose('"just a string"')).toBeNull();
  });
});
