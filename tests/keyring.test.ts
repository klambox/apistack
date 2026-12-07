import { describe, expect, it } from "vitest";
import { KeyringSecretStore } from "../src/core/secrets.js";

// Linux CI runners have no Secret Service, so this runs on macOS and Windows only.
describe.skipIf(process.platform === "linux")("OS keychain store", () => {
  it("stores, reads and deletes a value", async () => {
    const s = new KeyringSecretStore("apistack-test");
    const account = `ci-${process.pid}`;
    await s.set(account, "value-1");
    expect(await s.get(account)).toBe("value-1");
    await s.delete(account);
    expect(await s.get(account)).toBeUndefined();
  });
});
