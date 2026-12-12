import { api, store } from "./dom.js";

export const S = {
  cols: [], envs: [], info: null,
  sel: store.get("sel", null),            // { collection, endpoint }
  tab: store.get("tab", "docs"),        // Docs or Schema, inside API Docs
  section: store.get("section", "docs"), // the header tab
  scope: store.get("payload.scope", null), // { collection, folder }: the Payloads tab showing everything under a row; "" is the whole collection
  open: store.get("openCols", {}),
  q: "",
  loaded: false,
};
// Pinned endpoints, per collection: {collection: [id, ...]}. A browser-side choice like folds and the selection, kept per workspace origin.
const pins = store.get("pins", {});
export const isPinned = (collection, id) => !!pins[collection]?.includes(id);
export function togglePin(collection, id) {
  const list = new Set(pins[collection] ?? []);
  if (!list.delete(id)) list.add(id);
  if (list.size) pins[collection] = [...list]; else delete pins[collection];
  store.set("pins", pins); emitTree();
}
/** Drops a pin when its endpoint is deleted on purpose. Not done on reload: an endpoint that fails to load for a moment (a bad edit) must keep its pin. */
export function unpinAll(collection, ids) {
  const list = (pins[collection] ?? []).filter((i) => !ids.includes(i));
  if (list.length) pins[collection] = list; else delete pins[collection];
  store.set("pins", pins);
}
const treeSubs = new Set(), viewSubs = new Set();
export const onTree = (f) => treeSubs.add(f);
export const onView = (f) => viewSubs.add(f);
const emitTree = () => treeSubs.forEach((f) => f());
const emitView = () => viewSubs.forEach((f) => f());

let last = "";
let loaded = false;
/** Reloads collections. The tree re-renders only when something changed, so a poll never disturbs an editor. */
export async function reload({ force = false } = {}) {
  const d = await api("/api/ui/collections");
  S.envs = d.environments;
  S.envsHash = d.environments_hash;
  const key = JSON.stringify(d);
  S.cols = d.collections;
  if (S.sel && !endpointOf(S.sel.collection, S.sel.endpoint)) { S.sel = null; store.set("sel", null); emitView(); }
  S.loaded = true;   // before the tree is drawn: with no collections it is never drawn again, and would say "Loading" for ever
  if (force || key !== last) { last = key; emitTree(); }
  if (!loaded) { loaded = true; emitView(); } // the first render ran before any collection was known
}
/**
 * The one owner of "this page has unsaved edits". A page that is being edited registers { dirty, ask } here and clears it with null.
 * INVARIANT: a check is registered only while a page is in edit mode. refreshAll() relies on that to leave the page alone, and the
 * browser's own close/reload warning is wired here too, so no caller touches window.onbeforeunload.
 * Anything that would replace the page calls mayLeave(), which asks the user only when something really changed.
 */
let leaveCheck = null;
export const setLeaveCheck = (c) => {
  leaveCheck = c;
  window.onbeforeunload = c ? (e) => { if (c.dirty()) { e.preventDefault(); e.returnValue = ""; } } : null;
};
const mayLeave = async () => !leaveCheck || !leaveCheck.dirty() || (await leaveCheck.ask());

export async function select(collection, endpoint) {
  if (!(await mayLeave())) return;
  S.sel = { collection, endpoint }; store.set("sel", S.sel);
  S.scope = null; store.set("payload.scope", null);
  S.open[collection] = true; store.set("openCols", S.open);
  emitTree(); emitView();
}
/** A collection or folder row, clicked in the Payloads tab. It leaves the selected endpoint as it is, for API Docs. */
export async function selectScope(collection, folder = "") {
  if (!(await mayLeave())) return;
  S.scope = { collection, folder }; store.set("payload.scope", S.scope);
  emitTree(); emitView();
}
export async function setSection(s) { if (!(await mayLeave())) return false; S.section = s; store.set("section", s); emitTree(); emitView(); return true; }
/** The same question select() asks, for pages that swap their own content. */
export const canLeave = mayLeave;
export async function setTab(t) { if (!(await mayLeave())) return; S.tab = t; store.set("tab", t); emitView(); }
export const visibleEnvs = () => S.envs.filter((e) => !e.hidden);
export const envById = (id) => S.envs.find((e) => e.id === id);
/** The environment a collection targets. A hidden or missing one falls back to the first visible, without touching the file. */
export function envOf(col) {
  const vis = visibleEnvs();
  return vis.find((e) => e.id === col?.environment) ?? vis[0] ?? S.envs[0];
}
/** Persists the choice in the collection, so it survives reloads and is the same for everyone using the workspace. */
export async function chooseEnv(colName, id) {
  if (!(await mayLeave())) return;
  await api("/api/ui/collections/update", { name: colName, patch: { environment: id } });
  await reload({ force: true }); emitView();
}
/** What the number at the right of a sidebar row means: "history" (held run results) or "items" (endpoints inside a folder). Kept in this browser, like the other UI state. */
export const counterMode = () => { const m = store.get("counter", "history"); return m === "items" ? "items" : "history"; };
export function setCounterMode(m) { store.set("counter", m === "items" ? "items" : "history"); emitTree(); }
export function toggleOpen(name) { S.open[name] = !S.open[name]; store.set("openCols", S.open); emitTree(); }
export const collectionOf = (name) => S.cols.find((c) => c.name === name);
/** The text people read for a collection. Only for display: every key, link and request uses `name`, which never changes. */
export const colLabel = (c) => (typeof c === "string" ? collectionOf(c) : c)?.title || (typeof c === "string" ? c : c?.name) || "";
export const endpointOf = (c, id) => collectionOf(c)?.endpoints.find((e) => e.id === id);
/** Redraws the tree and the collection bar. The page itself is left alone while someone is editing it (a leave check is set only then),
 * so logging in or saving settings from a dialog never throws away unsaved edits. It redraws after Save or Cancel. */
export const refreshAll = () => { emitTree(); if (!leaveCheck) emitView(); };
export const refreshTree = () => emitTree();   // the numbers changed, the page did not
export function setQuery(q) { S.q = q; emitTree(); }
