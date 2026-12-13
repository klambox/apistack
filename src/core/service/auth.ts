import { responseLimit } from "../runner.js";
import { jsonPath } from "../jsonpath.js";
import { redactText, redactValue } from "../redact.js";
import { CREDENTIAL_HEADERS, resolveRequest, send, wireBody, type AuthProfile } from "../runner.js";
import { secretAccount, type StoredCredential } from "../secrets.js";
import { LoginResult, maskValues, jwtExpiry } from "./shared.js";
import type { Core } from "./core.js";
import type { LoadedWorkspace } from "../types.js";

/** Logging in and out. Credentials go to the secret store and nowhere else. */
export class Auth {
  constructor(private core: Core) {}

  async authStatus() {
    const w = this.core.ws();
    const out: { collection: string; profile: string; type: string; env: string; status: "logged_in" | "expired" | "not_logged_in" | "no_credential_needed"; expires_at?: string; from?: string; shared_with?: string[] }[] = [];
    const cache = new Map<string, Promise<string | undefined>>();   // sharing reads the same entry for several collections
    for (const c of w.collections) {
      for (const [name, p] of Object.entries(c.meta.auth_profiles ?? {})) {
        for (const e of w.meta.environments) {
          const base = { collection: c.meta.name, profile: name, type: p.type, env: e.id, ...(p.auth_from ? { from: p.auth_from } : {}) };
          if (p.type === "none") { out.push({ ...base, status: "no_credential_needed" }); continue; }
          const cred = await this.core.credential(w, c.meta.name, name, e.id, cache);
          const shared = this.core.sharedWith(w, c.meta.name, name, e.id).map((m) => m.collection);
          const expired = cred?.expires_at ? Date.parse(cred.expires_at) <= Date.now() : false;
          out.push({ ...base, status: !cred ? "not_logged_in" : expired ? "expired" : "logged_in", expires_at: cred?.expires_at, ...(shared.length ? { shared_with: shared } : {}) });
        }
      }
    }
    return out;
  }


  // ---------- login and secrets (human only) ----------
  /** Runs the login endpoint with credentials typed by the human, stores the token, forgets the credentials. */
  async humanLogin(collection: string, profileName: string, env: string, fields: Record<string, string>): Promise<LoginResult> {
    const w = this.core.ws();
    const c = w.collections.find((x) => x.meta.name === collection);
    const profile = c?.meta.auth_profiles?.[profileName] as AuthProfile | undefined;
    if (profile?.auth_from) return { ok: false, message: `This collection uses the login of ${profile.auth_from}. Log in there.` };
    if (!c || !profile?.login_endpoint) return { ok: false, message: "That profile has no login endpoint." };
    const ep = c.endpoints.find((e) => e.id === profile.login_endpoint && e.role === "login");
    const environment = w.meta.environments.find((e) => e.id === env);
    if (!ep || !environment) return { ok: false, message: "Unknown login endpoint or environment." };
    const req = resolveRequest(c.meta, ep, environment, { body: fields });
    const raw = await send(this.core.fetchImpl, req.method, req.url, req.headers, wireBody(req)).catch((e: Error) => ({ error: e.message }));
    if ("error" in raw) { this.core.audit.write({ type: "login_failed", actor: "human", collection, profile: profileName, env }); return { ok: false, message: "Login request failed to send." }; }
    // What the human may see of the answer. It is never written to runs/, learned data or watches: those are readable by the agent. The token
    // and every known secret are masked by value, so it stays hidden under any key name; the key names stay, so the person can read the right
    // token_extract path off it when the token is not found.
    const known = await this.core.knownSecrets(w, collection);
    const reveal = this.humanCanRevealToken();
    const shown = (token?: string): LoginResult["response"] => {
      // In a store the tool holds itself (unlocked file, session-only) the person may look at the token, as the reveal button allows, so it is left visible.
      // Typed fields and other known secrets stay masked. In the system keychain the token is masked by value and by key name.
      const secrets = [...known.filter((k) => !(reveal && k === token)), ...(reveal ? [] : token ? [token] : []), ...Object.values(fields)];   // a re-login can return the token already stored
      let parsed: unknown = raw.text;
      try { parsed = raw.text ? JSON.parse(raw.text) : ""; } catch { /* keep the text */ }
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw.headers)) if (!CREDENTIAL_HEADERS.test(k) && k.toLowerCase() !== "set-cookie") headers[k] = redactText(v, secrets);
      let body = reveal ? maskValues(parsed, secrets) : redactValue(parsed, secrets);
      const text = typeof body === "string" ? body : JSON.stringify(body);
      let truncated = false;
      const cap = responseLimit(w.meta.limits?.response_chars);
      if (text.length > cap) { body = text.slice(0, cap); truncated = true; }
      const revealed = reveal && !!token;
      if (revealed) this.core.audit.write({ type: "token_revealed", actor: "human", collection, profile: profileName, env, via: "login_response" });
      return { status: raw.status, ms: raw.ms, headers, body, truncated, ...(revealed ? { revealed: true } : {}) };
    };
    if (raw.status < 200 || raw.status >= 300) {
      this.core.audit.write({ type: "login_failed", actor: "human", collection, profile: profileName, env, status: raw.status });
      return { ok: false, message: `Login rejected (HTTP ${raw.status}).`, response: shown() };
    }
    const ex = profile.token_extract ?? { from: "body", path: "$.access_token" };
    let token: unknown, expiresIn: unknown;
    try {
      if (ex.from === "header") token = raw.headers[(ex.path ?? "authorization").toLowerCase()];
      else { const body = JSON.parse(raw.text); token = jsonPath(body, ex.path ?? "$.access_token"); if (ex.expires_in_path) expiresIn = jsonPath(body, ex.expires_in_path); }
    } catch { /* handled below */ }
    if (typeof token !== "string" || !token) return { ok: false, message: `Login succeeded (HTTP ${raw.status}) but no token was found at ${ex.path ?? "$.access_token"}. The response is shown below: set token_extract.path in the collection file to where the token is.`, response: shown() };
    const cred: StoredCredential = {
      value: token, obtained_at: new Date().toISOString(),
      expires_at: typeof expiresIn === "number" ? new Date(Date.now() + expiresIn * 1000).toISOString() : undefined,
      login_address: this.core.loginAddress(w, collection, profileName, env),
    };
    await this.core.o.secrets.set(secretAccount(w.meta.name, collection, profileName, env), JSON.stringify(cred));
    this.core.audit.write({ type: "login_succeeded", actor: "human", collection, profile: profileName, env, shared_with: this.sharedNames(w, collection, profileName, env) });
    return { ok: true, message: "Logged in.", expires_at: cred.expires_at, response: shown(token) };
  }


  /** For API key and basic profiles: the human types the static secret once. */
  async humanSetStaticSecret(collection: string, profileName: string, env: string, value: string, opts: { expires_in_minutes?: number } = {}): Promise<{ expires_at?: string }> {
    const w = this.core.ws();
    const p = w.collections.find((c) => c.meta.name === collection)?.meta.auth_profiles?.[profileName];
    if (!p) throw new Error("Unknown profile");
    if (p.auth_from) throw new Error(`This collection uses the login of ${p.auth_from}. Set it there.`);
    if (!w.meta.environments.some((e) => e.id === env)) throw new Error("Unknown environment");
    // A pasted token may carry its own expiry (a JWT's exp claim); an explicit "minutes from now" wins over it.
    const exp = opts.expires_in_minutes && opts.expires_in_minutes > 0 ? Date.now() + opts.expires_in_minutes * 60_000 : jwtExpiry(value);
    const cred: StoredCredential = { value, obtained_at: new Date().toISOString(), ...(exp ? { expires_at: new Date(exp).toISOString() } : {}), login_address: this.core.loginAddress(w, collection, profileName, env) };
    await this.core.o.secrets.set(secretAccount(w.meta.name, collection, profileName, env), JSON.stringify(cred));
    this.core.audit.write({ type: "secret_set", actor: "human", collection, profile: profileName, env, pasted: p.type === "login_endpoint" || undefined, shared_with: this.sharedNames(w, collection, profileName, env) });
    return { expires_at: cred.expires_at };
  }


  /**
   * Only for stores the tool itself holds (the encrypted file, or memory). The system keychain is never read back out:
   * its whole point is that the value does not leave it. Human surface only, and every reveal is audited.
   */
  humanCanRevealToken(): boolean { const k = this.core.o.secrets.kind; return (k === "vault" || k === "memory") && !this.core.o.secrets.isLocked?.(); }


  async humanRevealToken(collection: string, profileName: string, env: string): Promise<string> {
    if (!this.humanCanRevealToken()) throw new Error("Showing a token needs the encrypted file (unlocked) or session-only storage. The system keychain does not hand tokens back.");
    const w = this.core.ws();
    const cred = await this.core.credential(w, collection, profileName, env);
    if (!cred) throw new Error("There is no token saved for that.");
    this.core.audit.write({ type: "token_revealed", actor: "human", collection, profile: profileName, env });
    return cred.value;
  }


  private sharedNames(w: LoadedWorkspace, collection: string, profile: string, env: string): string | undefined {
    return this.core.sharedWith(w, collection, profile, env).map((m) => m.collection).join(",") || undefined;
  }


  /** With a shared login, logging out anywhere logs the whole group out; otherwise another member's token would keep this one logged in. */
  async humanLogout(collection: string, profileName: string, env: string): Promise<void> {
    const w = this.core.ws();
    if (w.collections.find((c) => c.meta.name === collection)?.meta.auth_profiles?.[profileName]?.auth_from) throw new Error("This collection borrows its login; log out of the collection that owns it.");
    const shared_with = this.sharedNames(w, collection, profileName, env);
    const mine = this.core.loginAddress(w, collection, profileName, env);
    for (const m of this.core.sharedWith(w, collection, profileName, env)) {
      const c = await this.core.storedCredential(w, m.collection, m.profile, env);
      // A token the member got from another address was never shared, so it stays.
      if (c && c.login_address === mine) await this.core.o.secrets.delete(secretAccount(w.meta.name, m.collection, m.profile, env));
    }
    await this.core.o.secrets.delete(secretAccount(w.meta.name, collection, profileName, env));
    this.core.audit.write({ type: "logout", actor: "human", collection, profile: profileName, env, shared_with });
  }
}
