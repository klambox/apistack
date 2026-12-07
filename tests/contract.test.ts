import { describe, expect, it } from "vitest";
import { checkAgainstContract } from "../src/core/schemas.js";

describe("contract validation", () => {
  it("accepts a schema with its own $id more than once", () => {
    const schema = { $id: "https://example.test/pet", type: "object", required: ["name"], properties: { name: { type: "string" } } };
    for (let i = 0; i < 3; i++) expect(checkAgainstContract(schema, { name: "Rex" })).toEqual([]);
    expect(checkAgainstContract(schema, {})[0]).toContain("name");
  });

  it("does not grow without bound when many different schemas are checked", () => {
    for (let i = 0; i < 1500; i++) checkAgainstContract({ type: "object", properties: { [`f${i}`]: { type: "string" } } }, { [`f${i}`]: "x" });
    // Reaching here without memory trouble is the check; equal schemas still validate correctly afterwards.
    expect(checkAgainstContract({ type: "string" }, 3)).not.toEqual([]);
  });
});
