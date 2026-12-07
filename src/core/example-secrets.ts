import type { Endpoint } from "./types.js";

/**
 * Examples are plain text in a file the agent reads. A real password typed there (the login template invites it) is a leak waiting to happen, so a
 * value under a password-like field is reported unless it is clearly a placeholder. Returns paths such as `examples[0].body.Password`.
 */
const SECRET_NAME = /^(pass(word|wd)?|pwd|passcode|secret|client_?secret|pin)$/i;
const PLACEHOLDER = /^(|\*+|x+|\.{3}|string|password|secret|changeme|change[-_ ]?me|example|placeholder|redacted|\[redacted\]|<[^>]*>|\{\{[^}]*\}\}|\$\{[^}]*\}|(your|my)[-_ ]?\w*|\[?(password|secret)[-_ ]?here\]?)$/i;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

function declaredSecretNames(ep: Endpoint): Set<string> {
  const out = new Set<string>();
  const props = ((ep.request as { body?: { schema?: { properties?: Obj } } } | undefined)?.body?.schema?.properties) ?? {};
  for (const [k, v] of Object.entries(props)) if (isObj(v) && (v.format === "password" || v.writeOnly === true)) out.add(k);
  return out;
}

export function exampleSecrets(ep: Endpoint): string[] {
  const declared = declaredSecretNames(ep);
  const hits: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}[${i}]`)); return; }
    if (!isObj(v)) return;
    for (const [k, x] of Object.entries(v)) {
      const p = path ? `${path}.${k}` : k;
      if ((SECRET_NAME.test(k) || declared.has(k)) && (typeof x === "string" || typeof x === "number") && !PLACEHOLDER.test(String(x).trim())) hits.push(p);
      else walk(x, p);
    }
  };
  walk(ep.examples ?? [], "examples");
  const ex = (ep.request as { body?: { example?: unknown } } | undefined)?.body?.example;
  if (ex !== undefined) walk(ex, "request.body.example");
  return hits;
}

export function exampleSecretWarning(label: string, hits: string[]): string {
  return `${label}: ${hits.slice(0, 3).join(", ")}${hits.length > 3 ? ` and ${hits.length - 3} more` : ""} hold${hits.length === 1 ? "s" : ""} a real-looking password in an example. Examples are plain text the agent can read: delete the value or write a placeholder such as "<password>".`;
}
