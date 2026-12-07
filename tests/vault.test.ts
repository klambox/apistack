import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { VaultSecretStore } from "../src/core/vault.js";

const file = () => join(mkdtempSync(join(tmpdir(), "apistack-vault-")), "vault.json");

it("keeps tokens encrypted on disk and readable only after the right passphrase", async () => {
  const f = file();
  const v = new VaultSecretStore(f);
  v.create("correct horse battery");
  await v.set("ws:col:prof:dev", "tok-SECRET-123");
  expect(readFileSync(f, "utf8")).not.toContain("tok-SECRET-123");
  expect(readFileSync(f, "utf8")).not.toContain("ws:col");

  const again = new VaultSecretStore(f);
  expect(again.isLocked()).toBe(true);
  expect(await again.get("ws:col:prof:dev")).toBeUndefined();
  expect(() => again.unlock("wrong passphrase")).toThrow("Wrong passphrase");
  expect(again.isLocked()).toBe(true);
  again.unlock("correct horse battery");
  expect(await again.get("ws:col:prof:dev")).toBe("tok-SECRET-123");
});

it("refuses writes while locked, ignores deletes, and locking forgets everything in memory", async () => {
  const f = file();
  const v = new VaultSecretStore(f);
  v.create("passphrase-1");
  await v.set("a", "1");
  v.lock();
  await expect(v.set("b", "2")).rejects.toThrow("locked");
  await v.delete("a");
  v.unlock("passphrase-1");
  expect(await v.get("a")).toBe("1");
  await v.delete("a");
  expect(await v.get("a")).toBeUndefined();
});

it("will not overwrite an existing vault and wants a real passphrase", () => {
  const f = file();
  expect(() => new VaultSecretStore(f).create("short")).toThrow("at least 8");
  new VaultSecretStore(f).create("long enough pass");
  expect(() => new VaultSecretStore(f).create("another long one")).toThrow("already exists");
  writeFileSync(f, "{}");
});
