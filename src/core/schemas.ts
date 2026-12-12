import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020Module from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";

// Both packages are CommonJS with a default export; under NodeNext the default import is the module object in types
// but the class/function at runtime, so unwrap defensively.
type AjvCtor = typeof import("ajv/dist/2020.js").default;
const Ajv2020 = ((Ajv2020Module as unknown as { default?: AjvCtor }).default ?? Ajv2020Module) as unknown as AjvCtor;
type Ajv2020 = InstanceType<AjvCtor>;
const addFormats = ((addFormatsModule as unknown as { default?: (a: unknown) => unknown }).default ?? addFormatsModule) as unknown as (a: unknown) => unknown;

// Schemas live in the repo, not in the workspace, so a workspace cannot loosen its own rules.
const SCHEMA_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "schemas");

export type SchemaName = "workspace" | "collection" | "endpoint" | "flow" | "inbox-item" | "payload";

let ajv: Ajv2020 | undefined;

function getAjv(): Ajv2020 {
  if (ajv) return ajv;
  const a = new Ajv2020({ allErrors: true, strict: false });
  addFormats(a);
  // Register every schema first: collection.schema.json references auth-profile.schema.json by relative id.
  for (const f of readdirSync(SCHEMA_DIR).filter((n) => n.endsWith(".schema.json"))) {
    a.addSchema(JSON.parse(readFileSync(join(SCHEMA_DIR, f), "utf8")));
  }
  ajv = a;
  return a;
}

/** Returns a list of human-readable problems, empty when the value is valid. */
export function validate(name: SchemaName, value: unknown): string[] {
  const v = getAjv().getSchema(`urn:apistack:schema:${name}:1`);
  if (!v) throw new Error(`Unknown schema ${name}`);
  if (v(value)) return [];
  return (v.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message ?? "invalid"}`);
}

// Contract schemas come from workspace files and are compiled on every check (live validation runs per keystroke).
// Ajv keeps each compiled schema forever, keyed by the schema object, so use a separate instance that is rebuilt
// when the cache grows, and key compiled validators by the schema's text so equal schemas compile once.
let contractAjv: Ajv2020 | undefined;
const contractCache = new Map<string, (v: unknown) => boolean>();
const MAX_CONTRACTS = 200;

/** By object identity first: resolved schemas are shared frozen objects, and stringifying a 130 KB one on every run or keystroke is the cost this avoids. */
const byObject = new WeakMap<object, (v: unknown) => boolean>();

function contractValidator(schema: object) {
  const known = byObject.get(schema);
  if (known) return known;
  const v = contractValidatorByText(schema);
  byObject.set(schema, v);
  return v;
}

function contractValidatorByText(schema: object) {
  const key = JSON.stringify(schema);
  const hit = contractCache.get(key);
  if (hit) return hit;
  if (contractCache.size >= MAX_CONTRACTS || !contractAjv) {
    contractCache.clear();
    contractAjv = new Ajv2020({ allErrors: true, strict: false });
    addFormats(contractAjv);
  }
  // A workspace schema may carry its own $id; compiling it twice would be refused, and we never resolve it by id.
  const { $id: _id, ...rest } = schema as Record<string, unknown>;
  const v = contractAjv.compile(rest);
  contractCache.set(key, v as (v: unknown) => boolean);
  return v;
}

/** Checks a value against a contract schema from a workspace file (not one of ours), for drift and live validation. */
export function checkAgainstContract(schema: object, value: unknown): string[] {
  try {
    const v = contractValidator(schema) as ((x: unknown) => boolean) & { errors?: { instancePath: string; message?: string }[] | null };
    if (v(value)) return [];
    return (v.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message ?? "invalid"}`);
  } catch (e) {
    return [`contract schema could not be compiled: ${(e as Error).message}`];
  }
}
