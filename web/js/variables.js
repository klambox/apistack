import { api, toast, el } from "./dom.js";
import { envById } from "./state.js";
import * as W from "./watch.js";

/**
 * Variables, client side: named values the person keeps (src/core/variables.ts holds them in a per-user file). A static one is a typed value; a
 * dynamic one (GUID, random string, random number, timestamp) is made fresh by the server each time it is used. Like a watched value, Use only
 * changes the text in the editor, and always the real value, so what is sent is what is shown.
 */
let items = [];
const subs = new Set();
export const onVariables = (f) => { subs.add(f); return () => subs.delete(f); };
const emit = () => subs.forEach((f) => f());
export const variables = () => items;
export async function refresh() { try { items = await api("/api/ui/variables"); } catch { return; } emit(); }

export const KIND_LABEL = { text: "Text", number: "Number", boolean: "Boolean", guid: "GUID", random_string: "Random string", random_number: "Random number", timestamp: "Timestamp" };
export const isDynamic = (k) => ["guid", "random_string", "random_number", "timestamp"].includes(k);

/** The variable saved, or the sentence the server gave for why not (thrown). */
export async function save(v, replaceId) { const r = await api("/api/ui/variable/save", { ...v, ...(replaceId ? { replace_id: replaceId } : {}) }); await refresh(); return r; }
export async function remove(v) { try { await api("/api/ui/variable/remove", { id: v.id }); items = items.filter((x) => x.id !== v.id); emit(); toast(`Deleted ${v.name}`); } catch (e) { toast(e.message, "fail"); } }
export const preview = (kind, options) => api("/api/ui/variable/preview", { kind, options });
/** The value to put in a payload: the stored one, or a fresh one from the server for a dynamic kind. */
export async function valueOf(v) { return isDynamic(v.kind) ? (await api("/api/ui/variable/generate", { id: v.id })).value : v.value; }

/** One line saying what a variable holds. */
export function describe(v) {
  const o = v.options ?? {};
  if (v.kind === "text") return JSON.stringify(v.value);
  if (v.kind === "number" || v.kind === "boolean") return String(v.value);
  if (v.kind === "guid") return `GUID · new each use${o.format === "upper" ? " · upper" : o.format === "nodash" ? " · no dashes" : ""}`;
  if (v.kind === "random_string") return `random string · ${o.length ?? 16} chars · ${({ alnum: "letters and digits", alpha: "letters", digits: "digits", hex: "hex", lower: "lowercase" })[o.charset ?? "alnum"]}`;
  if (v.kind === "random_number") return `random number · ${o.min ?? 0} to ${o.max ?? 1000000}`;
  const off = o.offset_seconds ? ` ${o.offset_seconds > 0 ? "+" : "−"}${Math.abs(o.offset_seconds)}s` : "";
  return `timestamp · ${({ iso: "ISO 8601", unix: "Unix seconds", unix_ms: "Unix ms" })[o.format ?? "iso"]} · now${off}`;
}
/** The type a value of this variable has, as the slots in a payload name types. */
export function typeOf(v) {
  const o = v.options ?? {};
  if (v.kind === "number") return Number.isInteger(v.value) ? "integer" : "number";
  if (v.kind === "boolean") return "boolean";
  if (v.kind === "random_number") return "integer";
  if (v.kind === "timestamp") return o.format === "unix" || o.format === "unix_ms" ? "integer" : "string";
  return "string";   // text, guid, random string
}
const accepts = (slotType, have) => slotType === "any" || slotType === have || (slotType === "number" && have === "integer");
const word = (t) => (t === "integer" ? "an integer" : t === "string" ? "text" : t === "boolean" ? "true or false" : t === "number" ? "a number" : "any value");

/** The variables that apply in an environment: every global one and that environment's own, the environment's winning over a global of the same name. */
export function forEnv(envId) {
  const byName = new Map();
  for (const v of items) if (v.scope === "global") byName.set(v.name, v);
  for (const v of items) if (v.scope === "env" && v.env === envId) byName.set(v.name, v);
  return [...byName.values()];
}

/** { ok, slot, why } for a variable against the payload on screen: the value under the caret if the caret is on one, else a slot with the same key. */
export function compat(v, list = W.slots()) {
  const target = W.getTarget();
  if (!target) return { ok: false, why: "Open an endpoint's Payload to use this value." };
  if (v.scope === "env" && v.env !== target.env) return { ok: false, why: `This variable belongs to ${envById(v.env)?.name ?? v.env}; you are working in ${envById(target.env)?.name ?? target.env}.` };
  const have = typeOf(v);
  const caret = target.editor.hasFocus() ? list.find((s) => s.line === target.editor.caretLine()) : null;
  const named = list.filter((s) => s.key && s.key.toLowerCase() === v.name.toLowerCase());
  const pool = caret ? [caret] : named;
  if (!pool.length) return { ok: false, why: "Nothing in the current JSON has this name. Put the caret on a value to use it there." };
  const fit = pool.filter((s) => accepts(s.type, have));
  if (!fit.length) return { ok: false, why: `Not compatible: ${pool[0].path.replace(/^\$\./, "")} wants ${word(pool[0].type)}, this is ${word(have).replace(/^an? /, "")}.` };
  const slot = fit.find((s) => s.value === null || s.value === "") ?? fit[0];
  return { ok: true, slot, why: `Use: put ${isDynamic(v.kind) ? "a new " + KIND_LABEL[v.kind].toLowerCase() : W.fmtValue(v.value)} in ${slot.path.replace(/^\$\./, "")}` };
}

/** The best variable for an empty or filled slot by name (the chip over the editor), or null. */
export function suggestionFor(slot, envId) {
  return forEnv(envId).find((v) => v.name.toLowerCase() === (slot.key ?? "").toLowerCase() && accepts(slot.type, typeOf(v))) ?? null;
}

/** Puts the value in the slot. Resolves true when done. */
export async function use(v) {
  const c = compat(v);
  if (!c.ok) { toast(c.why, "fail"); return false; }
  const target = W.getTarget();
  let value;
  try { value = await valueOf(v); } catch (e) { toast(e.message, "fail"); return false; }
  const editor = target.editor;
  const slot = editor.leaves().find((l) => l.path === c.slot.path) ?? c.slot;
  editor.replaceRange(slot.from, slot.to, JSON.stringify(value));
  const again = editor.leaves().find((l) => l.path === slot.path);
  if (again) editor.flash(again.from);
  toast(`${slot.key ?? v.name} set to ${W.fmtValue(value)}`, "ok");
  return true;
}

