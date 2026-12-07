import { describe, expect, it } from "vitest";
import { jsonPath } from "../src/core/jsonpath.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The helper reads CodeMirror's syntax tree, which needs a browser; here we check the path dialect it writes against the core parser with a
// stand-in tree walker over parsed JSON, and check the source keeps its rules (the real thing is exercised in the browser).
const src = readFileSync(join(process.cwd(), "web/js/jsontree.js"), "utf8");
describe("jsontree paths", () => {
  it("writes the dialect the core JSONPath reads", () => {
    const PLAIN = /^[A-Za-z0-9_-]+$/;
    const seg = (k: string) => (PLAIN.test(k) ? "." + k : k.includes("'") ? null : `['${k}']`);
    const walk = (v: any, p: string, out: [string, unknown][]) => {
      if (v && typeof v === "object" && !Array.isArray(v)) { for (const [k, x] of Object.entries(v)) { const s = seg(k); if (s !== null) walk(x, p + s, out); } }
      else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`, out));
      else out.push([p, v]);
    };
    const doc = { body: { id: 7, "a-b": { c: "x" }, "with space": 1, lines: [{ sku: "A", qty: 2 }, { sku: "B" }], "it's": 5 } };
    const out: [string, unknown][] = []; walk(doc, "$", out);
    expect(out.map(([p]) => p)).toContain("$.body.lines[1].sku");
    expect(out.map(([p]) => p)).not.toContain("$.body.it's");
    for (const [p, v] of out) expect(jsonPath(doc, p), p).toEqual(v);
  });
  it("keeps the same segment rules as the helper", () => {
    expect(src).toContain("/^[A-Za-z0-9_-]+$/"); expect(src).toContain("key.includes(\"'\")");
  });
});
