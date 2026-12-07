import { describe, expect, it } from "vitest";
import { decide } from "../src/core/gate.js";

const dev = { production: false };
const prod = { production: true };

describe("approval gate", () => {
  it("requires approval by default", () => {
    expect(decide({ requires_human: true }, dev)).toMatchObject({ allowed: true, needsApproval: true });
  });
  it("is fail-closed when requires_human is missing or not a boolean", () => {
    expect(decide({} as never, dev)).toMatchObject({ needsApproval: true });
    expect(decide({ requires_human: "no" } as never, dev)).toMatchObject({ needsApproval: true });
    expect(decide({ requires_human: null } as never, dev)).toMatchObject({ needsApproval: true });
  });
  it("lets a declared read skip approval outside production", () => {
    expect(decide({ requires_human: false, safety: "read" }, dev)).toMatchObject({ allowed: true, needsApproval: false });
  });
  it("ignores requires_human=false for writes and destructive calls", () => {
    expect(decide({ requires_human: false, safety: "write" }, dev)).toMatchObject({ needsApproval: true });
    expect(decide({ requires_human: false, safety: "destructive" }, dev)).toMatchObject({ needsApproval: true });
    expect(decide({ requires_human: false }, dev)).toMatchObject({ needsApproval: true });
  });
  it("always needs approval in production", () => {
    expect(decide({ requires_human: false, safety: "read" }, prod)).toMatchObject({ needsApproval: true });
  });
  it("never lets an agent run a login endpoint", () => {
    expect(decide({ requires_human: false, safety: "read", role: "login" }, dev)).toMatchObject({ allowed: false });
    expect(decide({ requires_human: false, safety: "read", role: "login" }, prod)).toMatchObject({ allowed: false });
  });
});
