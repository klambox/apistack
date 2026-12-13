import { hasRef } from "../refs.js";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse, parseDocument, stringify } from "yaml";
import { type RunInput, type RunResult } from "../runner.js";
import { checkAgainstContract, validate } from "../schemas.js";
import { applyDiffs, diffSchemas, emptyObserved, merge, emptyNode, toSchema, type ObservedFile, type Slot, type JsonSchema } from "../learn.js";
import type { Endpoint, LoadedWorkspace } from "../types.js";
import { writeAtomic } from "../atomic.js";
import { ENDPOINT_ID, FieldRow, fieldRows } from "./shared.js";
import type { Core } from "./core.js";

/** What real runs teach about an endpoint, how it compares with the declared contract, and promoting it. */
export class Learning {
  constructor(private core: Core) {}

  /** True when the endpoint and environment exist, so a watch cannot name something made up. */
  humanKnows(collection: string, endpoint: string, env: string): boolean { return this.core.context({ collection, endpoint, env }).error === undefined; }


  /** Checks a payload against the declared schema, or the observed one when nothing is declared. */
  humanValidatePart(collection: string, id: string, part: string, value: unknown): { source: "declared" | "observed" | "none"; problems: string[] } {
    const ep = this.core.ws().collections.find((c) => c.meta.name === collection)?.endpoints.find((e) => e.id === id);
    if (!ep) throw new Error(`Unknown endpoint ${collection}/${id}`);
    const declared = this.declaredSchema(ep, part);
    if (declared) return { source: "declared", problems: checkAgainstContract(declared, value) };
    const slot = this.readObserved(collection, id);
    const node = part === "request" ? slot?.request?.node : slot?.responses[part]?.node;
    if (node) return { source: "observed", problems: checkAgainstContract(toSchema(node), value) };
    return { source: "none", problems: [] };
  }


  // ---------- learned schema ----------
  private observedFile(collection: string, id: string) {
    if (!ENDPOINT_ID.test(id)) throw new Error("Invalid endpoint id");
    return join(this.core.collectionDir(collection), "observed", `${id}.json`);
  }

  readObserved(collection: string, id: string): ObservedFile | undefined {
    const f = this.observedFile(collection, id);
    if (!existsSync(f)) return undefined;
    try { return JSON.parse(readFileSync(f, "utf8")) as ObservedFile; } catch { return undefined; }
  }


  private declaredSchema(ep: Endpoint, part: string): JsonSchema | undefined {
    if (part === "request") return (ep.request as { body?: { schema?: JsonSchema } } | undefined)?.body?.schema;
    return ep.responses?.[part]?.schema as JsonSchema | undefined;
  }


  /** Called after every run, from the UI or the agent. Production runs teach types only; no sample values are kept. */
  learn(w: LoadedWorkspace, run: RunInput, result: RunResult, actor: "human" | "agent", _secrets: string[]) {
    if (result.status >= 500 || result.status === 401 || result.status === 403) return;
    const jsonLike = (v: unknown) => v !== null && typeof v === "object";
    const hasResponse = jsonLike(result.body);
    const body = (result.input as { body?: unknown } | undefined)?.body;
    const hasRequest = result.status >= 200 && result.status < 300 && jsonLike(body);
    if (!hasResponse && !hasRequest) return;
    const production = w.meta.environments.find((e) => e.id === run.env)?.production === true;
    const file = this.observedFile(run.collection, run.endpoint);
    const obs: ObservedFile = (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as ObservedFile) : undefined) ?? emptyObserved(run.endpoint);
    obs.runs.total++;
    if (actor === "agent") obs.runs.by_ai++;
    if (hasResponse) {
      const slot: Slot = (obs.responses[String(result.status)] ??= { runs: 0, node: emptyNode() });
      slot.runs++;
      merge(slot.node, result.body, !production);
    }
    if (hasRequest) {
      obs.request ??= { runs: 0, node: emptyNode() };
      obs.request.runs++;
      merge(obs.request.node, body, !production);
    }
    obs.updated_at = new Date().toISOString();
    mkdirSync(join(this.core.collectionDir(run.collection), "observed"), { recursive: true });
    writeAtomic(file, JSON.stringify(obs, null, 2), "utf8");
  }


  /** What the Schema tab shows: per part, field rows with how often each was seen and how it compares with the declared schema. */
  observedView(collection: string, id: string) {
    const ep = this.core.ws().collections.find((c) => c.meta.name === collection)?.endpoints.find((e) => e.id === id);
    if (!ep) throw new Error(`Unknown endpoint ${collection}/${id}`);
    const obs = this.readObserved(collection, id);
    const parts: Record<string, { runs: number; fields: FieldRow[]; diffs: number; declared: boolean }> = {};
    const add = (key: string, slot: Slot | undefined) => {
      if (!slot) return;
      const schema = toSchema(slot.node);
      const declared = this.declaredSchema(ep, key);
      const diffs = diffSchemas(declared, schema);
      parts[key] = { runs: slot.runs, fields: fieldRows(slot.node, diffs), diffs: diffs.length, declared: declared !== undefined };
    };
    add("request", obs?.request);
    for (const [status, slot] of Object.entries(obs?.responses ?? {})) add(status, slot);
    return { runs: obs?.runs ?? { total: 0, by_ai: 0 }, parts };
  }


  /** Copies observed pieces into the declared schema. Diffs are recomputed here, so the client only names paths. */
  humanPromote(collection: string, id: string, part: string, paths: string[] | "all"): { promoted: number } {
    const ep = this.core.ws().collections.find((c) => c.meta.name === collection)?.endpoints.find((e) => e.id === id);
    if (!ep) throw new Error(`Unknown endpoint ${collection}/${id}`);
    // Promoting writes a whole schema into the endpoint file. When that schema comes from schemas/*.json it would copy the shared one in and undo the sharing.
    const rawEp = this.core.ws().collections.find((c) => c.meta.name === collection)?.raw[id];
    if (rawEp && hasRef(part === "request" ? (rawEp.request as { body?: unknown } | undefined)?.body : rawEp.responses?.[part])) {
      throw new Error("This schema comes from a shared file in schemas/ ($ref). Edit that file instead, so every endpoint using it stays in step.");
    }
    const obs = this.readObserved(collection, id);
    const slot = part === "request" ? obs?.request : obs?.responses[part];
    if (!slot) throw new Error("Nothing observed for that part yet");
    const observed = toSchema(slot.node);
    const declared = this.declaredSchema(ep, part);
    const all = diffSchemas(declared, observed);
    const chosen = paths === "all" ? all : all.filter((d) => paths.includes(d.path));
    if (!chosen.length) return { promoted: 0 };
    const next = applyDiffs(declared, chosen, observed);
    const file = this.core.endpointFile(collection, id);
    const source = readFileSync(file, "utf8");
    const target = part === "request" ? ["request", "body"] : ["responses", part];
    // Preferred: edit the document in place so comments survive. A file that shares nodes with YAML anchors can fail
    // to print once a node is replaced; then fall back to plain data, which loses comments but never loses content.
    let text: string;
    try {
      const doc = parseDocument(source);
      if (part === "request") { if (!doc.hasIn([...target, "content_type"])) doc.setIn([...target, "content_type"], "application/json"); }
      else if (!doc.hasIn([...target, "description"])) doc.setIn([...target, "description"], `Observed ${part} response`);
      doc.setIn([...target, "schema"], doc.createNode(next, { aliasDuplicateObjects: false }));
      text = doc.toString();
      if (!parse(text)) throw new Error("empty");
    } catch {
      const plain = parse(source) as Record<string, any>;
      let cur = plain;
      for (const k of target) cur = (cur[k] ??= {});
      if (part === "request") cur.content_type ??= "application/json"; else cur.description ??= `Observed ${part} response`;
      cur.schema = next;
      text = stringify(plain, { aliasDuplicateObjects: false });
    }
    const problems = validate("endpoint", parse(text));
    if (problems.length) throw new Error(`Promoting would make the endpoint invalid: ${problems.join("; ")}`);
    writeAtomic(file, text, "utf8");
    this.core.audit.write({ type: "schema_promoted", actor: "human", collection, endpoint: id, part, count: chosen.length });
    this.core.notice("schema.promoted", { collection, endpoint: id }, `Human promoted ${chosen.length} observed field(s) of the ${part} schema into ${collection}/${id}.`);
    return { promoted: chosen.length };
  }
}
