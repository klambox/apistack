import { store } from "./dom.js";

/**
 * Run results you made from this page, kept in this browser's localStorage so a refresh does not lose them.
 * They are what the server already masked (tokens never reach the page), and downloaded files are not kept, only their description.
 * Per collection/endpoint/environment, newest last, at most PER_KEY each and MAX_TOTAL overall. A result bigger than MAX_ONE stays in memory
 * for this visit only, and a full or blocked storage never breaks the page: the oldest results go first until it fits.
 * localStorage is per origin. The server now listens on a port derived from the workspace path, so a workspace keeps the same origin across restarts
 * and its held runs survive them; a different workspace has a different origin and its own history.
 */
const PER_KEY = 20, MAX_TOTAL = 80, MAX_ONE = 200_000, BUDGET = 3_000_000;
const KEY = "runs";
let seq = 0;
const listeners = new Set();

const revive = (r) => ({ ...r, at: new Date(r.at) });
const held = new Map(Object.entries(store.get(KEY, {})).map(([k, list]) => [k, list.map(revive)]));

const total = () => [...held.values()].reduce((n, l) => n + l.length, 0);
function persist() {
  // Drop the oldest results first until the whole thing fits; those that are too large to store are skipped, not lost for this visit.
  const rows = [];
  for (const [k, list] of held) for (const r of list) if (!r.volatile) rows.push({ k, r, s: JSON.stringify(r).length });   // volatile: holds a token you chose to see; kept for this visit only
  const keep = rows.filter((x) => x.s <= MAX_ONE).sort((a, b) => b.r.at - a.r.at);
  let used = 0; const out = {};
  for (const x of keep) { if (used + x.s > BUDGET) continue; used += x.s; (out[x.k] ??= []).unshift(x.r); }
  store.set(KEY, out);
}
const changed = () => { for (const f of listeners) f(total()); };

/** The live array for one endpoint+environment. Callers keep it and see additions and removals; it is never replaced. */
export function runsFor(key) { if (!held.has(key)) held.set(key, []); return held.get(key); }
export function addRun(key, rec) {
  rec.id = `${Date.now().toString(36)}${(++seq).toString(36)}`;
  const list = runsFor(key); list.push(rec);
  while (list.length > PER_KEY) list.shift();
  // Over the overall cap: remove the oldest result anywhere.
  while (total() > MAX_TOTAL) {
    let oldest = null; for (const l of held.values()) if (l.length && (!oldest || l[0].at < oldest[0].at)) oldest = l;
    oldest.shift();
  }
  persist(); changed();
}
export function dropRun(key, rec) { const l = runsFor(key); const i = l.indexOf(rec); if (i >= 0) l.splice(i, 1); persist(); changed(); }
export const heldCount = total;
/** How many results are held for one endpoint, summed over its environments (keys are collection/endpoint/environment). */
export function heldForEndpoint(collection, id) { const pre = `${collection}/${id}/`; let n = 0; for (const [k, l] of held) if (k.startsWith(pre)) n += l.length; return n; }
/** Empties every list in place so open pages notice, then forgets them. */
export function clearRuns() { for (const l of held.values()) l.length = 0; held.clear(); persist(); changed(); for (const f of cleared) f(); }
const cleared = new Set();
/** onChange gets the new total; onCleared lets an open page drop what it was showing. Both return a function that stops listening. */
export const onRunsChange = (f) => { listeners.add(f); return () => listeners.delete(f); };
export const onRunsCleared = (f) => { cleared.add(f); return () => cleared.delete(f); };
