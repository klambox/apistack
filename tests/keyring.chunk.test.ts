import { describe, expect, it } from "vitest";
import { KeyringSecretStore, type KeyringEntry } from "../src/core/secrets.js";

/** A fake keyring that refuses what Windows refuses: a value over 2560 UTF-16 units. */
function fake() {
  const m = new Map<string, string>();
  const open = (s: string, a: string): KeyringEntry => ({
    getPassword: async () => m.get(`${s}|${a}`) ?? null,
    setPassword: async (v) => { if (v.length > 2560) throw new Error("Value is longer than the platform limit of 2560 chars"); m.set(`${s}|${a}`, v); },
    deletePassword: async () => m.delete(`${s}|${a}`),
  });
  return { m, store: new KeyringSecretStore("t", open) };
}

describe("keyring store with long values", () => {
  const long = JSON.stringify({ value: "x".repeat(6000), obtained_at: "now", refresh_token: "y".repeat(1500) });
  it("stores a value over the platform limit and reads it back whole", async () => {
    const { store } = fake();
    await store.set("acct", long);
    expect(await store.get("acct")).toBe(long);
  });
  it("keeps short values as one plain entry", async () => {
    const { store, m } = fake();
    await store.set("acct", "short");
    expect(m.size).toBe(1);
    expect(await store.get("acct")).toBe("short");
  });
  it("removes leftover parts when a long value is replaced by a shorter one, and on delete", async () => {
    const { store, m } = fake();
    await store.set("acct", long);
    await store.set("acct", "x".repeat(1500));
    expect(await store.get("acct")).toBe("x".repeat(1500));
    expect(m.size).toBe(3);   // head + 2 parts, nothing left of the old 8
    await store.delete("acct");
    expect(m.size).toBe(0);
    expect(await store.get("acct")).toBeUndefined();
  });
});
