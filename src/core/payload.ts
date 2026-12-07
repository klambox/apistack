import type { Endpoint } from "./types.js";

/** The keys a run's input may have. Anything else used to be dropped without a word, which sent requests with no body. */
export const INPUT_KEYS = ["path_params", "query", "headers", "body"];

type Schema = Record<string, unknown>;
/** Property names a body schema accepts at its top level, composition included (the schema has its $refs followed already). */
export function bodyProps(schema: unknown, depth = 0): string[] {
  if (!schema || typeof schema !== "object" || depth > 4) return [];
  const s = schema as Schema;
  const out = new Set(Object.keys((s.properties as Schema | undefined) ?? {}));
  for (const k of ["allOf", "anyOf", "oneOf"]) for (const sub of Array.isArray(s[k]) ? (s[k] as unknown[]) : []) for (const p of bodyProps(sub, depth + 1)) out.add(p);
  return [...out];
}

/** A message when `input` has keys a run cannot use, naming them and the likely fix; undefined when it is fine. */
export function inputKeyProblem(ep: Endpoint, input: unknown): string | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== "object" || Array.isArray(input)) return "input must be an object with path_params, query, headers and body.";
  const unknown = Object.keys(input).filter((k) => !INPUT_KEYS.includes(k));
  if (!unknown.length) return undefined;
  const names = bodyProps((ep.request as { body?: { schema?: unknown } } | undefined)?.body?.schema);
  const looksLikeBody = !("body" in input) && names.length > 0 && unknown.every((k) => names.includes(k));
  return `Unknown input key${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}. Input has path_params, query, headers and body.` +
    (looksLikeBody ? ` ${unknown.length === 1 ? "That is a field" : "Those are fields"} of this endpoint's body: put ${unknown.length === 1 ? "it" : "them"} under "body".` : "");
}
