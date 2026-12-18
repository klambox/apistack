import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script, no types
import { allowed, licenceProblems } from "../scripts/check-licenses.mjs";

describe("check-licenses", () => {
  it("reads SPDX expressions: OR needs one allowed side, AND needs both", () => {
    expect(allowed("MIT")).toBe(true);
    expect(allowed("(MIT OR GPL-3.0)")).toBe(true);
    expect(allowed("MIT AND GPL-3.0")).toBe(false);
    expect(allowed("GPL-3.0-only")).toBe(false);
    expect(allowed("LGPL-2.1")).toBe(false);
    expect(allowed(undefined)).toBe(false);
  });

  it("checks what ships and skips the dev tree", () => {
    const lock = { packages: {
      "": { name: "apistack" },
      "node_modules/ok": { version: "1.0.0", license: "MIT" },
      "node_modules/tool": { version: "1.0.0", license: "GPL-3.0", dev: true },
      "node_modules/a/node_modules/bad": { version: "2.0.0", license: "AGPL-3.0" },
      "node_modules/none": { version: "1.0.0" },
    } };
    const vendor = "==== editor@1.0.0 (MIT) ====\n==== other@2.0.0 (GPL-2.0) ====\n";
    expect(licenceProblems(lock, vendor)).toEqual(["bad@2.0.0: AGPL-3.0", "none@1.0.0: no licence in package-lock.json", "web/vendor: other@2.0.0: GPL-2.0"]);
  });
});
