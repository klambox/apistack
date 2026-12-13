const SENSITIVE_KEY = /pass(word|wd)?|token|secret|authorization|api[-_]?key|cookie|credential|session/i;
const MARK = "[redacted]";
export const isSensitiveKey = (key: string) => SENSITIVE_KEY.test(key);

/** Replaces every known secret value and every sensitive-looking key, in any nesting. */
export function redactValue(value: unknown, secrets: readonly string[] = []): unknown {
  const known = secrets.filter((s) => s.length >= 4);
  const scrub = (s: string): string => {
    let out = s;
    for (const k of known) out = out.split(k).join(MARK);
    // Bearer/Basic credentials and JWT-shaped strings that were not registered as secrets.
    out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${MARK}`);
    out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, MARK);
    return out;
  };
  const walk = (v: unknown, key?: string): unknown => {
    if (key && SENSITIVE_KEY.test(key) && v !== null && v !== undefined && typeof v !== "object") return MARK;
    if (typeof v === "string") return scrub(v);
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x, k)]));
    }
    return v;
  };
  return walk(value);
}

export function redactText(text: string, secrets: readonly string[] = []): string {
  return redactValue(text, secrets) as string;
}

/**
 * Cheap check for text that looks like a credential, used to refuse tool input from an agent.
 * It cannot stop a human typing a secret in chat; it only keeps obvious ones out of data and logs.
 */
export function looksLikeSecret(text: string): boolean {
  return (
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./.test(text) ||
    /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/i.test(text) ||
    /\b(password|passwd|pwd|secret|api[_-]?key|token)\s*[:=]\s*\S{4,}/i.test(text)
  );
}

const CREDENTIAL_KEY = /^(pass(word|wd)?|secret|client[-_]?secret|token|access[-_]?token|refresh[-_]?token|api[-_]?key|authorization|credentials?)$/i;

/**
 * True when structured tool input carries a credential: a credential-named key with a value,
 * or any string that looks like one. Needed because JSON puts a quote between key and colon,
 * which the plain-text check does not match.
 */
export function containsCredential(value: unknown): boolean {
  if (typeof value === "string") return looksLikeSecret(value);
  if (Array.isArray(value)) return value.some(containsCredential);
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).some(([k, v]) => {
      if (CREDENTIAL_KEY.test(k) && v !== null && v !== undefined && v !== "") return true;
      return containsCredential(v);
    });
  }
  return false;
}
