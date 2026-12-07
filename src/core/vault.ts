import { randomBytes, createCipheriv, createDecipheriv, scryptSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { SecretStore } from "./secrets.js";
import { writeAtomic } from "./atomic.js";

/**
 * Tokens in one encrypted file, for machines where the system keychain is missing or too small (Windows Credential
 * Manager refuses long values; a headless Linux box has no Secret Service). The key comes from a passphrase the human
 * types once per session and is kept only in this process's memory, so until it is unlocked nothing can be read and
 * runs that need a login report needs_login. The file sits in the per-user config folder, never in a workspace.
 */
interface VaultFile { v: 1; salt: string; iv: string; tag: string; data: string }

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const deriveKey = (pass: string, salt: Buffer) => scryptSync(pass, salt, 32, SCRYPT);

export class VaultSecretStore implements SecretStore {
  readonly kind = "vault" as const;
  private key: Buffer | null = null;
  private salt: Buffer | null = null;
  private entries = new Map<string, string>();
  constructor(private file: string) {}

  exists() { return existsSync(this.file); }
  isLocked() { return this.key === null; }

  /** Creates a new, empty vault protected by the passphrase and leaves it unlocked. Refuses to overwrite one. */
  create(passphrase: string) {
    if (this.exists()) throw new Error("A vault already exists. Unlock it instead.");
    if (passphrase.length < 8) throw new Error("Use a passphrase of at least 8 characters.");
    this.salt = randomBytes(16); this.key = deriveKey(passphrase, this.salt); this.entries = new Map();
    this.persist();
  }

  unlock(passphrase: string) {
    const f = JSON.parse(readFileSync(this.file, "utf8")) as VaultFile;
    const salt = Buffer.from(f.salt, "base64"); const key = deriveKey(passphrase, salt);
    try {
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(f.iv, "base64")); d.setAuthTag(Buffer.from(f.tag, "base64"));
      const plain = Buffer.concat([d.update(Buffer.from(f.data, "base64")), d.final()]).toString("utf8");
      this.entries = new Map(Object.entries(JSON.parse(plain) as Record<string, string>));
    } catch { throw new Error("Wrong passphrase."); }
    this.salt = salt; this.key = key;
  }

  lock() { this.key = null; this.entries = new Map(); }

  private persist() {
    if (!this.key || !this.salt) throw new Error("The token vault is locked. Unlock it in Settings, Tokens.");
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([c.update(JSON.stringify(Object.fromEntries(this.entries)), "utf8"), c.final()]);
    const out: VaultFile = { v: 1, salt: this.salt.toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") };
    mkdirSync(dirname(this.file), { recursive: true });
    writeAtomic(this.file, JSON.stringify(out), { encoding: "utf8", mode: 0o600 });
  }

  async get(a: string) { return this.entries.get(a); }
  async set(a: string, v: string) { if (!this.key) throw new Error("The token vault is locked. Unlock it in Settings, Tokens."); this.entries.set(a, v); this.persist(); }
  async delete(a: string) { if (!this.key) return; if (this.entries.delete(a)) this.persist(); }
}
