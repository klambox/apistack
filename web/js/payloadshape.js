/**
 * What the Payload box holds is a document { path_params, query, body }, not the body itself. People used to Swagger UI paste the body straight in, and a
 * body without its "body" key used to go out as a request with no body at all (the server then answers 415). This decides what Run may do with the document.
 *   ok      nothing wrong, send it
 *   wrap    every key at the root is a field of the body (or of the form) and there is no "body" key: ask once, then send the keys as the body
 *   block   a key nothing can take (a typo, or fields mixed with path_params/query): do not send, say which key and what is allowed
 *   nobody  the endpoint documents a body, the document has none and no stray keys: ask once whether to send without one
 */
export const DOC_KEYS = ["path_params", "query", "body"];

/** Property names a body schema (already followed through $ref) accepts at its top level, composition included. */
export function schemaProps(schema, depth = 0) {
  if (!schema || typeof schema !== "object" || depth > 4) return [];
  const out = new Set(Object.keys(schema.properties ?? {}));
  for (const k of ["allOf", "anyOf", "oneOf"]) for (const s of Array.isArray(schema[k]) ? schema[k] : []) for (const p of schemaProps(s, depth + 1)) out.add(p);
  return [...out];
}

/** payload: the parsed document. ctx: { hasBody, useForm, bodyProps: string[], formNames: string[], method }. Returns { kind, unknown }. */
export function classifyPayload(payload, ctx) {
  const unknown = Object.keys(payload).filter((k) => !DOC_KEYS.includes(k));
  const has = (k) => k in payload;
  if (unknown.length) {
    const names = ctx.useForm ? ctx.formNames : ctx.bodyProps;
    const fits = (ctx.hasBody || ctx.useForm) && names.length > 0 && unknown.every((k) => names.includes(k));
    // Mixed with the real keys it is ambiguous (is the payload a document or a body?), so it is not guessed.
    if (fits && !has("body") && !has("path_params") && !has("query")) return { kind: "wrap", unknown };
    return { kind: "block", unknown };
  }
  if (ctx.hasBody && !ctx.useForm && !has("body") && /^(POST|PUT|PATCH)$/i.test(ctx.method ?? "POST")) return { kind: "nobody", unknown };
  return { kind: "ok", unknown };
}

export function shapeMessage(c, ctx) {
  const what = ctx.useForm ? "form fields" : "body";
  if (c.kind === "wrap") return `These keys are ${what} fields, not a payload: ${c.unknown.join(", ")}. Run will ask to send them as the ${ctx.useForm ? "form" : "\"body\""}.`;
  if (c.kind === "block") return `Unknown key${c.unknown.length === 1 ? "" : "s"} ${c.unknown.join(", ")}. The payload has path_params, query and body; put the ${what} under "body". Nothing is sent until this is fixed.`;
  if (c.kind === "nobody") return 'No "body" key, so no body is sent. This endpoint documents a body: Run will ask before sending without one.';
  return "";
}
