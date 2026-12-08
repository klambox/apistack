import { AsyncEntry } from "@napi-rs/keyring";

/**
 * Where credentials live. The agent-facing API never exposes values, only status.
 * There is deliberately no plaintext file implementation: an agent running as the same OS user could read it.
 */
export interface SecretStore {
  get(account: string): Promise<string | undefined>;
  set(account: string, value: string): Promise<void>;
  delete(account: string): Promise<void>;
  /** Which kind of store this is, for the Settings page. */
  readonly kind?: "keychain" | "vault" | "memory";
  /** True while the store cannot be read, for example an encrypted vault nobody has unlocked this session. */
  isLocked?(): boolean;
}

/** Lets the Settings page change where tokens are kept without restarting the server. */
export class SwitchableSecretStore implements SecretStore {
  constructor(public current: SecretStore) {}
  get kind() { return this.current.kind; }
  isLocked() { return this.current.isLocked?.() ?? false; }
  get(a: string) { return this.current.get(a); }
  set(a: string, v: string) { return this.current.set(a, v); }
  delete(a: string) { return this.current.delete(a); }
}

export class MemorySecretStore implements SecretStore {
  readonly kind = "memory" as const;
  private m = new Map<string, string>();
  async get(a: string) { return this.m.get(a); }
  async set(a: string, v: string) { this.m.set(a, v); }
  async delete(a: string) { this.m.delete(a); }
}

/** The few calls the store needs from a keyring entry; a test replaces them. */
export interface KeyringEntry { getPassword(): Promise<string | null>; setPassword(v: string): Promise<void>; deletePassword(): Promise<boolean | void> }

// Windows Credential Manager refuses a value over 2560 UTF-16 units, and a JWT plus a refresh token can pass that. Long values are split
// over several entries; the main entry then holds only this marker and the number of parts. Short values are stored as they always were.
const CHUNK = 1000;
const MARK = "\u0001apistack-chunks:";

/** macOS Keychain, Windows Credential Manager, Linux Secret Service. */
export class KeyringSecretStore implements SecretStore {
  readonly kind = "keychain" as const;
  constructor(private service = "apistack", private open: (service: string, account: string) => KeyringEntry = (s, a) => new AsyncEntry(s, a)) {}
  private entry(account: string) { return this.open(this.service, account); }
  private part(account: string, i: number) { return this.entry(`${account}#${i}`); }
  private async chunkCount(account: string): Promise<number> {
    try {
      const head = await this.entry(account).getPassword();
      return head?.startsWith(MARK) ? Number(head.slice(MARK.length)) || 0 : 0;
    } catch { return 0; }
  }
  async get(account: string) {
    try {
      const head = (await this.entry(account).getPassword()) ?? undefined;
      if (!head?.startsWith(MARK)) return head;
      const n = Number(head.slice(MARK.length));
      let out = "";
      for (let i = 0; i < n; i++) { const p = await this.part(account, i).getPassword(); if (p === null || p === undefined) return undefined; out += p; }
      return out;
    } catch { return undefined; }
  }
  async set(account: string, value: string) {
    const old = await this.chunkCount(account);
    const n = value.length > CHUNK ? Math.ceil(value.length / CHUNK) : 0;
    if (n === 0) await this.entry(account).setPassword(value);
    else {
      for (let i = 0; i < n; i++) await this.part(account, i).setPassword(value.slice(i * CHUNK, (i + 1) * CHUNK));
      await this.entry(account).setPassword(MARK + n);   // written last, so a failure part-way leaves the previous value readable
    }
    for (let i = n; i < old; i++) { try { await this.part(account, i).deletePassword(); } catch { /* already gone */ } }
  }
  async delete(account: string) {
    const n = await this.chunkCount(account);
    for (let i = 0; i < n; i++) { try { await this.part(account, i).deletePassword(); } catch { /* already gone */ } }
    try { await this.entry(account).deletePassword(); } catch { /* already gone */ }
  }
}

export interface StoredCredential {
  /** bearer token, API key, or "user:pass" for basic */
  value: string;
  obtained_at: string;
  expires_at?: string;
  refresh_token?: string;
  /** "METHOD url" of the login this was obtained for. A token is only shared with a collection whose login is exactly this. */
  login_address?: string;
}

/** One credential per environment: a dev token must never be sent to staging or production. */
export function secretAccount(workspace: string, collection: string, profile: string, env: string): string {
  return `${workspace}:${collection}:${profile}:${env}`;
}
