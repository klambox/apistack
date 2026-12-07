import type { Endpoint } from "./types.js";

/** Compact text an AI agent can read cheaply: the contract without the whole spec. */
export function endpointCard(collection: string, e: Endpoint): string {
  const lines: string[] = [];
  lines.push(`${e.method} ${e.path}   [${collection}/${e.id}]`);
  if (e.summary) lines.push(e.summary);
  lines.push(`status: ${e.status ?? "draft"} | safety: ${e.safety ?? "unknown"} | requires_human: ${e.requires_human}${e.role ? ` | role: ${e.role}` : ""}`);
  if (e.auth?.profile) lines.push(`auth profile: ${e.auth.profile}`);
  const req = e.request as { query?: object; path_params?: object; body?: { schema?: object } } | undefined;
  if (req?.path_params) lines.push(`path params: ${Object.keys(req.path_params).join(", ")}`);
  if (req?.query) lines.push(`query: ${Object.keys(req.query).join(", ")}`);
  if (req?.body?.schema) lines.push(`body: ${JSON.stringify(req.body.schema)}`);
  for (const [code, r] of Object.entries(e.responses ?? {})) {
    lines.push(`${code}: ${r.description ?? ""}${r.schema ? " " + JSON.stringify(r.schema) : ""}`.trimEnd());
  }
  if (e.marks?.length) lines.push(`marks: ${e.marks.join(", ")}`);
  if (e.notes) lines.push(`notes: ${e.notes}`);
  return lines.join("\n");
}
