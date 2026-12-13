import { api, toast, el } from "./dom.js";
import { S, envById, collectionOf, envOf } from "./state.js";
import { openModal } from "./modal.js";
import { nameFits as keyFits } from "./payload-days.js";

/**
 * Watched parameters, client side. The list lives in a per-user file on the server (src/core/watch.ts), which also learns the last value of each
 * watch from the runs made here. This module keeps a copy for the panel and the editors, and knows which watch fits the JSON on screen.
 * Nothing here ever sends a value anywhere: "Use" only changes the text in the editor, and Run is still a separate step.
 */
let items = [];
const subs = new Set();
export const onWatches = (f) => { subs.add(f); return () => subs.delete(f); };
const emit = () => subs.forEach((f) => f());
export const watches = () => items;

export async function refresh() {
  try { items = await api("/api/ui/watches"); } catch { return; }
  emit();
}
const set = (next) => { items = next; emit(); };

const same = (w, a) => w.collection === a.collection && w.endpoint === a.endpoint && w.env === a.env && w.root === a.root && w.path === a.path;
export const find = (a) => items.find((w) => same(w, a));
/** Adds the address, or removes it when it is already watched. */
export async function toggle(a) {
  const have = find(a);
  try {
    if (have) { await api("/api/ui/watch/remove", { id: have.id }); set(items.filter((w) => w !== have)); toast("Stopped watching " + label(have)); }
    else { const w = await api("/api/ui/watch/add", a); set([...items.filter((x) => x.id !== w.id), w]); toast("Watching " + label(w), "ok"); }
  } catch (e) { toast(e.message, "fail"); }
}
export async function pin(w, pinned) {
  try { const r = await api("/api/ui/watch/pin", { id: w.id, pinned }); set(items.map((x) => (x.id === w.id ? r : x))); toast((pinned ? "Pinned " : "Unpinned ") + label(w)); } catch (e) { toast(e.message, "fail"); }
}
export async function remove(w) {
  try { await api("/api/ui/watch/remove", { id: w.id }); set(items.filter((x) => x !== w)); toast("Stopped watching " + label(w)); } catch (e) { toast(e.message, "fail"); }
}
export async function clearAll() {
  try { const r = await api("/api/ui/watch/clear", {}); set([]); toast(`Stopped watching ${r.removed} parameter${r.removed === 1 ? "" : "s"}`); } catch (e) { toast(e.message, "fail"); }
}

// ---------- reading an item ----------
/** The last property name in a path: $.body.lines[0].sku gives sku. */
export function keyOf(path) { const m = [...path.matchAll(/\.([A-Za-z0-9_-]+)|\['([^']+)'\]/g)].at(-1); return m ? (m[1] ?? m[2]) : null; }
/** The path as the person reads it, without the root: body.customer.id becomes customer.id, lines[0].sku stays. */
export const shortPath = (path) => path.replace(/^\$\.(body\.)?/, "").replace(/^\$/, "");
export const label = (w) => `${w.endpoint} › ${w.root === "request" ? "sent › " : ""}${shortPath(w.path)}`;
/** Parent path (collection shown only when two collections would read the same) and the parameter name. */
export function parts(w) {
  const segs = shortPath(w.path).split(/\.(?![^\[]*\])/);
  const name = segs.pop();
  const dup = items.some((x) => x !== w && x.endpoint === w.endpoint && x.collection !== w.collection);
  // "sent" tells a value you send apart from one that came back under the same name
  return { parent: [dup ? w.collection : null, w.endpoint, w.root === "request" ? "sent" : null, ...segs].filter(Boolean).join(" › ") + " ›", name };
}
export const fmtValue = (v) => (v === undefined ? "" : JSON.stringify(v));
export const ageOf = (iso) => {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`;
};

// ---------- the JSON on screen ----------
/**
 * The payload editor currently on the page: { collection, endpoint, env, editor, typeOf(path) }. The runner registers it and releases it
 * when the editor is destroyed, so a closed page never keeps an editor alive.
 */
let target = null;
const tsubs = new Set();
export const onTarget = (f) => { tsubs.add(f); return () => tsubs.delete(f); };
/** The payload editor, or null when it is no longer on the page (the Schema tab, another endpoint): sweepEditors only runs when another editor is made. */
const live = () => (target && target.editor.host.isConnected ? target : null);
export const getTarget = live;
export function setTarget(t) {
  target = t;
  const off = t.editor.subscribe(() => tsubs.forEach((f) => f()));
  t.release = () => { off(); if (target === t) { target = null; tsubs.forEach((f) => f()); } };
  tsubs.forEach((f) => f());
  return t.release;
}

const ROOTS = /^\$\.(path_params|query|body)(?=$|[.\[])/;
const typeOfValue = (v) => (typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number") : typeof v === "string" ? "string" : typeof v === "boolean" ? "boolean" : "any");
const accepts = (slotType, have) => slotType === "any" || slotType === have || (slotType === "number" && have === "integer");
const word = (t) => (t === "integer" ? "an integer" : t === "string" ? "text" : t === "boolean" ? "true or false" : t === "number" ? "a number" : "any value");
const isEmpty = (l) => l.value === null || l.value === "";

/** The scalar slots in the payload editor right now, each with the type it wants (from the schema when there is one, else from its current value). */
export function slots() {
  const target = live();
  if (!target) return [];
  return target.editor.leaves().filter((l) => ROOTS.test(l.path)).map((l) => ({ ...l, type: target.typeOf?.(l.path) ?? (l.value === null || l.value === "" ? "any" : typeOfValue(l.value)) }));
}
const nameFits = (w, slot) => { const k = keyOf(w.path); return !!k && !!slot.key && (k === slot.key || (k === "id" && /Id$/.test(slot.key))); };

/** { ok, slot, why }: whether this watch fits a slot in the JSON on screen, and a sentence saying so or saying why not. */
export function compat(w, list = slots()) {
  const target = live();
  if (!target) return { ok: false, why: "Open an endpoint's Payload to use this value." };
  if (w.value === undefined || w.value === null) return { ok: false, why: "No value yet. Run the request that returns it." };
  if (w.truncated) return { ok: false, why: "The value is too large to use; only a preview is kept." };
  const have = typeOfValue(w.value);
  const named = list.filter((s) => nameFits(w, s));
  if (!named.length) return { ok: false, why: "Nothing in the current JSON takes this value." };
  const fit = named.filter((s) => accepts(s.type, have));
  if (!fit.length) return { ok: false, why: `Not compatible: ${named[0].path.replace(/^\$\./, "")} wants ${word(named[0].type)}, this is ${have === "string" ? "text" : word(have).replace(/^an? /, "")}.` };
  const slot = fit.find(isEmpty) ?? fit[0];
  return { ok: true, slot, why: `Use: put ${fmtValue(w.value)} in ${slot.path.replace(/^\$\./, "")}` };
}

/** The first empty slot a watch fits, for the inline suggestion; null when none. Pinned watches are offered first, then the newest value. */
/** The chip appears without being asked, so it is stricter than Use: an `id` fits a key ending in Id only when the key's stem (order in orderId) is part of the watch's endpoint. */
const chipFits = (w, slot) => keyFits(keyOf(w.path), w.endpoint, slot.key);
export function suggestionFor(slot) {
  const target = live();
  const fits = items.filter((w) => w.value != null && !w.truncated && chipFits(w, slot) && accepts(slot.type, typeOfValue(w.value)));
  fits.sort((a, b) => Number(b.pinned) - Number(a.pinned) || String(b.at ?? "").localeCompare(String(a.at ?? "")));
  return fits.find((w) => !target || w.env === target.env) ?? fits[0] ?? null;
}

/** Puts the value into the fitting slot after a sentence of warning when it came from somewhere else. Resolves true when it was applied. */
export function use(w) {
  const c = compat(w);
  const target = live();
  if (!c.ok) { toast(c.why, "fail"); return Promise.resolve(false); }
  const warn = [];
  if (w.env !== target.env) warn.push(`This value is from ${envById(w.env)?.name ?? w.env}, and you are working in ${envById(target.env)?.name ?? target.env}.`);
  if (envById(w.env)?.production) warn.push("It came from production.");
  const go = () => {
    const { editor } = target;
    // The slot may have moved if the text changed since the panel drew: look it up again by path.
    const slot = editor.leaves().find((l) => l.path === c.slot.path) ?? c.slot;
    editor.replaceRange(slot.from, slot.to, JSON.stringify(w.value));
    const again = editor.leaves().find((l) => l.path === slot.path);
    if (again) editor.flash(again.from);
    toast(`${slot.key} set to ${fmtValue(w.value)}`, "ok");
    return true;
  };
  if (!warn.length) return Promise.resolve(go());
  return new Promise((resolve) => openModal({
    title: "Use this value?", width: 440,
    body: el("p", {}, `${warn.join(" ")} Put ${fmtValue(w.value)} in ${c.slot.path.replace(/^\$\./, "")}? Nothing is sent until you press Run.`),
    onClose: () => resolve(false),
    actions: ({ close }) => [el("button", { type: "button", onclick: close }, "Cancel"), el("button", { type: "button", class: "primary", onclick: () => { resolve(go()); close(); } }, "Use value")],
  }));
}

/** The colour name of an environment (the human's own label colour), for the mark on a row. */
export const envColor = (id) => envById(id)?.color || "grey";
export const currentEnvId = () => { const sel = S.sel && collectionOf(S.sel.collection); return envOf(sel)?.id; };
