/**
 * The Payloads tab: the requests kept for one endpoint. The list sits under the endpoint tree in the left panel, the chosen one is shown
 * (and edited) in the middle. Besides the saved ones it lists what runs actually sent (history) and the examples written in the endpoint
 * file, both read only. A collection or folder row shows everything under it at once, and the calendar narrows any of these by day.
 */
import { el, api, toast, icon, iconButton, store, accentFold, debounce } from "./dom.js";
import { openModal, confirmRemove } from "./modal.js";
import { openMenu } from "./popmenu.js";
import { createEditor, sweepEditors } from "./editor.js";
import { attachWatchTools } from "./watch-editor.js";
import { createRunner, payloadTools, loadDraft, differsFromDraft } from "./runner.js";
import { methodBadge } from "./sidebar.js";
import { setPayloadIndex, setPayloadRange, endpointText, searchTerm } from "./payload-index.js";
import { S, onView, onTree, reload, setLeaveCheck, endpointOf, collectionOf, colLabel, select, refreshTree, envOf } from "./state.js";
import { calendar } from "./calendar.js";
import { filterChips, inRange, pinHit, shortDate as date, usedDays } from "./payload-days.js";
import * as W from "./watch.js";
import { GROUP_BY, groupChips, sentAt } from "./payload-groups.js";
import { PAGE, neighbour, pageLimit } from "./payload-chips.js";

const KEYS = ["path_params", "query", "headers", "body"];
const ui = { split: 1 / 3, keepOpen: false, epOpen: true, plOpen: true, group: "none", view: "compact", ...store.get("payload.ui", {}) };
const keepUi = () => { store.set("payload.ui", ui); setPayloadRange(ui.range); };
setPayloadRange(ui.range);
const picks = store.get("payload.sel", {});

let side = null, host = null;          // the left panel, and the middle of the page while this tab is up
let P = null;                          // { key, collection, folder, scope, ep, sources, login, problems, keepDays } of what is on screen
let defs = new Map();                  // endpoint definitions fetched for actions, by collection/endpoint
let edit = null;                       // { id, hash, name, was, text, original, note, tags } while editing
let editor = null;
let indexSig = null;                   // the tree numbers the index was read at; null means read it again

// ---------- data ----------
const q = (o) => new URLSearchParams(o).toString();
const active = () => S.section === "payloads";
const scope = () => (S.scope && collectionOf(S.scope.collection) ? S.scope : null);
/** What the person is looking at: one endpoint, or a collection or folder. */
const keyNow = () => { const s = scope(); return s ? `${s.collection}//${s.folder}` : S.sel ? `${S.sel.collection}/${S.sel.endpoint}` : ""; };
const under = (c, id, folder) => { const g = c.endpoints.find((e) => e.id === id)?.folder ?? ""; return !folder || g === folder || g.startsWith(folder + "/"); };
/** The number the tree shows for it, to notice that something changed. */
const countNow = () => {
  if (!P?.scope) return endpointOf(P.collection, P.endpoint)?.payloads ?? 0;
  const c = collectionOf(P.collection);
  return c ? c.endpoints.filter((e) => under(c, e.id, P.folder)).reduce((n, e) => n + (e.payloads ?? 0), 0) : 0;
};
async function defOf(collection, endpoint) {
  const k = `${collection}/${endpoint}`;
  if (!defs.has(k)) defs.set(k, (await api(`/api/ui/endpoint?${q({ collection, id: endpoint })}`)).endpoint);
  return defs.get(k);
}

const countsNow = () => S.cols.map((c) => c.endpoints.map((e) => e.payloads ?? 0).join()).join(";");
/** Every chip of every endpoint, for the tree: what a search finds and what a range of days leaves. */
async function refreshIndex() {
  indexSig = countsNow();
  try {
    const all = await api("/api/ui/payload-index");
    setPayloadIndex(Object.fromEntries(Object.entries(all).map(([k, chips]) => [k, chips.map((c) => (c.at ? { ...c, name: when(c.at) } : c))])));
    refreshTree();
  } catch { /* the tree then shows totals and the search matches endpoints only */ }
}

async function load() {
  const key = keyNow(), s = scope(), sel = S.sel;
  if (!key) { P = null; return draw(); }
  let next;
  if (s) {
    const data = await api(`/api/ui/payload-scope?${q({ collection: s.collection, folder: s.folder })}`);
    next = { key, collection: s.collection, folder: s.folder, scope: true, sources: data.endpoints, login: false, problems: data.endpoints.flatMap((e) => e.problems), keepDays: data.keep_days };
  } else {
    defs.delete(`${sel.collection}/${sel.endpoint}`);
    const [ep, data] = await Promise.all([defOf(sel.collection, sel.endpoint), api(`/api/ui/payloads?${q({ collection: sel.collection, endpoint: sel.endpoint })}`)]);
    next = { key, collection: sel.collection, endpoint: sel.endpoint, ep, sources: [{ ...data, id: sel.endpoint, method: ep.method, path: ep.path }], login: data.login, problems: data.problems, keepDays: data.keep_days };
  }
  if (keyNow() !== key || !active()) return;   // the person moved on while we waited
  if (P?.key !== key) edit = null;
  P = next;
  draw();
}
const loadSoon = () => load().catch((e) => { P = null; host?.replaceChildren(el("div", { class: "empty" }, e.message)); });

let page = { key: "", limit: PAGE };    // how many chips of the list on screen are drawn
const judged = new Map();               // what the check said about a text, so a redraw does not show a blank line first
const clock = (d) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
function when(at) {
  const d = new Date(at);
  return d.toDateString() === new Date().toDateString() ? clock(d) : full(at);
}
// the year is written only when it is not this one
const full = (at) => { const d = new Date(at), y = d.getFullYear(); return `${date(d)}${y === new Date().getFullYear() ? "" : ` ${y}`} ${clock(d)}`; };
const tone = (run) => (!run ? "" : run.status === 0 || run.status >= 500 ? "bad" : run.status >= 400 ? "warn" : "good");
const answer = (run) => (run.status ? `answered ${run.status}` : "got no answer");
const by = (run) => (run.actor === "agent" ? "agent" : "you");
const lastUse = (it) => [it.last_run?.at, it.updated_at].filter(Boolean).sort().pop() ?? "";
const titleOf = (it) => (it.kind === "history" ? `History ${when(it.last_run.at)}` : it.name);
const statusChip = (it) => (it.last_run ? el("span", { class: "chip pl-st " + tone(it.last_run) }, String(it.last_run.status || "no answer")) : el("span", { class: "chip" }, "never run"));
const about = (it) => {
  if (it.kind === "example") return "in the endpoint file · change it in API Docs, or clone it here";
  if (it.last_run) return `${full(it.last_run.at)} · ${it.last_run.env} · ${by(it.last_run)}`;
  return `saved ${date(new Date(it.updated_at))}${it.saved_by === "ai" ? " by your AI" : ""}`;
};
/** The newest runs, one per line: when, what came back, where, who. */
function runList(it) {
  const runs = it.recent ?? [];
  if (!runs.length) return it.kind === "saved" ? el("div", { class: "hint" }, `Never run · saved ${date(new Date(it.updated_at))}`) : null;
  const earlier = it.uses.length - runs.length;
  return el("div", { class: "pl-runs" }, ...runs.flatMap((r) => [el("span", {}, full(r.at)), el("span", { class: "st " + tone(r) }, String(r.status || "none")), el("span", { class: "hint" }, r.env), el("span", { class: "hint" }, by(r))]),
    ...(earlier > 0 ? [el("span", { class: "hint pl-earlier" }, `and ${earlier} earlier run${earlier === 1 ? "" : "s"}`)] : []));
}
/**
 * Saved payloads and history together, most recently used on top, then the file's examples. A chip's id carries its endpoint: two
 * endpoints can have the same history entry (an empty request), and every action goes to the chip's own endpoint.
 */
function items() {
  if (!P) return [];
  const used = [], examples = [];
  for (const s of P.sources) {
    const own = { collection: P.collection, endpoint: s.id, method: s.method, path: s.path };
    for (const p of s.payloads) used.push({ ...p, ...own, id: `${s.id}/${p.id}`, pid: p.id, kind: "saved", content: `${s.id}/${p.entry}` });
    for (const h of s.history) used.push({ ...h, ...own, id: `${s.id}/history:${h.id}`, entry: h.id, kind: "history", content: `${s.id}/${h.id}`, name: when(h.last_run.at) });
    s.examples.forEach((request, i) => examples.push({ ...own, id: `${s.id}/example:${i}`, kind: "example", name: s.examples.length > 1 ? `Example ${i + 1}` : "Example", request, uses: [] }));
  }
  return [...used.sort((a, b) => lastUse(b).localeCompare(lastUse(a))), ...examples];
}
const picked = () => { const list = inRange(items(), ui.range); return list.find((x) => x.id === picks[P?.key]) ?? list[0]; };
const pick = (id) => { picks[P.key] = id; store.set("payload.sel", picks); };

// ---------- pinned watches ----------
/** The pinned watches as pinHit wants them, in the order the Watch panel lists them. */
const pins = () => W.watches().filter((w) => w.pinned).map((w) => ({ name: W.keyOf(w.path), endpoint: w.endpoint }));
const pinKey = () => JSON.stringify(W.watches().filter((x) => x.pinned).map((w) => [w.path, w.value]));
let pinsDrawn = "";

// ---------- unsaved edits ----------
const dirty = () => !!edit && (edit.text !== edit.original || edit.name !== edit.was);
/** Keep editing, keep the changes as a new payload, or drop them. Resolves true when the person may move on. */
const askDiscard = () => new Promise((resolve) => {
  const p = parsed(edit.text);
  let answered = false;
  const answer_ = (go) => { answered = true; resolve(go); };
  openModal({
    title: "Leave these changes?",
    body: el("p", {}, `"${edit.name || "New payload"}" has changes that are not saved. Saved payloads and history are not touched.`),
    onClose: () => { if (!answered) resolve(false); },
    actions: ({ close }) => [
      el("button", { type: "button", class: "safe", onclick: close }, "Keep editing"),
      el("button", { type: "button", disabled: p.error ? true : null, title: p.error ?? "", onclick: () => {
        answered = true; close();
        askName(edit.name ? `${edit.name} copy` : "", async (name) => { await send({ request: p.value, note: edit.note, tags: edit.tags, name }); resolve(true); }, () => resolve(false));
      } }, "Save as new…"),
      el("button", { type: "button", class: "danger", onclick: () => { edit = null; setLeaveCheck(null); answer_(true); close(); } }, "Discard changes"),
    ],
  });
});
function stopEditing() { edit = null; setLeaveCheck(null); }
/** Anything that would replace the text on screen goes through here first. */
async function leaveThen(then) {
  if (dirty() && !(await askDiscard())) return;
  stopEditing(); then();
}
function startEditing(from) {
  const text = JSON.stringify(from.request, null, 2);
  const { collection, endpoint, method, path } = from;
  edit = { owner: { collection, endpoint, method, path }, id: from.pid, hash: from.hash, name: from.name, was: from.name, note: from.note, tags: from.tags, text, original: from.pid ? text : "", source: from.source };
  setLeaveCheck({ dirty, ask: askDiscard });
  draw();
  editor?.focus?.();
}

// ---------- actions ----------
const parsed = (text) => {
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== "object" || Array.isArray(v)) return { error: "The payload must be a JSON object." };
    const extra = Object.keys(v).filter((k) => !KEYS.includes(k));
    return extra.length ? { error: `Unknown part "${extra[0]}". Use only ${KEYS.join(", ")}.` } : { value: v };
  } catch (e) { return { error: `Not valid JSON: ${e.message}` }; }
};

async function send(body) {
  const { collection, endpoint } = edit.owner;
  const r = await api("/api/ui/payload/save", { collection, endpoint, ...body });
  stopEditing(); ui.range = null; keepUi(); refreshTree(); pick(`${endpoint}/${r.id}`);   // a payload just saved has not run: a date range would hide it
  await reload({ force: true }); await refreshIndex(); await load();
  toast("Payload saved", "ok");
}

function askName(initial, then, onCancel) {
  let saved = false;
  const name = el("input", { value: initial, placeholder: "e.g. Name only", autocomplete: "off", "aria-label": "Name" });
  const err = el("div", { class: "chip fail hidden", style: "height:auto;white-space:normal;border-radius:6px" });
  const save = async (close) => {
    if (!name.value.trim()) return name.focus();
    try { await then(name.value.trim()); saved = true; close(); } catch (e) { err.textContent = e.message; err.classList.remove("hidden"); }
  };
  openModal({
    title: "Save payload",
    onClose: () => { if (!saved) onCancel?.(); },
    body: [el("label", { class: "field" }, el("span", {}, "Name"), name),
      el("p", { class: "hint" }, "Saved exactly as written, in your workspace files. Your AI can read them, passwords included."), err],
    actions: ({ close }) => [el("button", { type: "button", onclick: close }, "Cancel"), el("button", { type: "button", class: "primary", onclick: () => save(close) }, "Save")],
  });
}

async function save(asNew = false) {
  if (!edit) return;
  const p = parsed(edit.text);
  if (p.error) return toast(p.error, "fail");
  const rest = { request: p.value, note: edit.note, tags: edit.tags };
  if (!edit.id || asNew) {
    const initial = edit.id ? `${edit.name} copy` : edit.name;
    return askName(initial, (name) => send({ ...rest, name }));
  }
  if (!dirty()) return;
  try { await send({ ...rest, id: edit.id, base_hash: edit.hash, name: edit.name.trim() || edit.was }); } catch (e) { toast(e.message, "fail"); }
}

const newPayload = () => leaveThen(() => {
  const skeleton = createRunner({ collection: P.collection, ep: P.ep }).skeleton();
  const { method, path } = P.ep;
  startEditing({ collection: P.collection, endpoint: P.endpoint, method, path, name: "", request: Object.fromEntries(Object.entries(skeleton).filter(([, v]) => v !== undefined)) });
});
// A history entry has no name of its own, so its copy starts as a new payload.
const clone = (it) => leaveThen(() => {
  const own = { collection: it.collection, endpoint: it.endpoint, method: it.method, path: it.path, request: it.request };
  startEditing(it.kind === "history" ? { ...own, name: "" } : { ...own, name: `${it.name} copy`, note: it.note, tags: it.tags, source: it.id });
});

function removeHistory(it) {
  confirmRemove({
    title: "Delete from history?", action: "Delete", keep: "Keep it",
    text: `This request and ${it.runs === 1 ? "its run" : `all ${it.runs} runs of it`} are removed for good, not moved to .trash. Saved payloads stay; one with the same content no longer shows as run. Run results are not touched.`,
    run: async () => {
      try {
        await api("/api/ui/history/delete", { collection: it.collection, endpoint: it.endpoint, id: it.entry });
        await reload({ force: true }); await refreshIndex(); await load();
        toast("Deleted from history", "ok");
      } catch (e) { toast(e.message, "fail"); }
    },
  });
}

async function openInDocs(it) {
  const { collection, endpoint } = it;
  const runner = createRunner({ collection, ep: await defOf(collection, endpoint) });
  // What the person typed in API Docs and has not sent is theirs: it is never replaced without asking.
  if (differsFromDraft({ collection, endpoint, env: runner.env, request: it.request, form: runner.useForm ?? false })) {
    const ok = await new Promise((resolve) => confirmRemove({
      title: "Replace your text in API Docs?", action: "Replace", keep: "Keep mine",
      text: "API Docs already holds other text for this endpoint. Loading this payload replaces it.", run: () => resolve(true), onKeep: () => resolve(false),
    }));
    if (!ok) return;
  }
  loadDraft({ collection, endpoint, env: runner.env, request: it.request, form: runner.useForm ?? false });
  if (P.scope) await select(collection, endpoint);
  document.querySelector('nav.tabs [data-tab="docs"]')?.click();
  toast("Payload loaded", "ok");
}

function remove(it) {
  confirmRemove({
    title: "Delete payload?", action: "Delete", keep: "Keep it",
    text: `"${it.name}" is moved to .trash in the workspace and deleted from there after 30 days. The endpoint and its other payloads are not touched.`,
    run: async () => {
      try {
        await api("/api/ui/payload/delete", { collection: it.collection, endpoint: it.endpoint, id: it.pid });
        await reload({ force: true }); await refreshIndex(); await load();
        toast("Payload deleted", "ok");
      } catch (e) { toast(e.message, "fail"); }
    },
  });
}

// ---------- the preview of a chip: the card a click would open, laid over the one on the page ----------
let peek = null, peekCode = null, peekWait = 0;
function hidePeek() { clearTimeout(peekWait); peekCode?.destroy(); peek?.remove(); document.querySelector(".pl-arrow")?.remove(); peek = peekCode = null; }
function showPeek(it, chip) {
  hidePeek();
  const card = host?.querySelector(".pl-view");
  // The selected chip is on the page already. In the narrow drawer the page is covered.
  if (!card || chip.getAttribute("aria-pressed") === "true" || getComputedStyle(side).position === "fixed") return;
  const r = card.getBoundingClientRect(), c = chip.getBoundingClientRect();
  const line = el("div", { class: "row pl-vhead" }), holder = el("div", { class: "pl-editor" });
  const actions = el("span", { class: "row pl-acts ep-actions" });
  viewHead(line, actions, it);
  peek = el("section", { class: "pl-card pl-view pl-peek", "aria-hidden": "true", inert: "" }, line, holder, runList(it));
  Object.assign(peek.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  const arrow = el("div", { class: "pl-arrow" });
  document.body.append(peek, arrow);
  peekCode = createEditor(holder, { doc: JSON.stringify(it.request, null, 2), readOnly: true, status: judged.get(textKey(it))?.text || "Valid JSON." });
  codeFor(it).judge(peekCode, false);
  const hit = pinHit(peekCode.value, pins());
  if (hit) peekCode.markLine(hit.line);
  Object.assign(arrow.style, { left: `${r.left - 9}px`, top: `${Math.max(r.top + 12, Math.min(r.bottom - 12, c.top + c.height / 2)) - 9}px` });
}
addEventListener("keydown", (e) => { if (e.key === "Escape") hidePeek(); });

// ---------- left panel ----------
let folding = null;   // the fold waiting for the pointer to leave the panel
function dropFold() { if (folding) side?.removeEventListener("pointerleave", folding); folding = null; }
/** Folding the endpoint list moves the chips up. Under a mouse that would pull the next chip away, so it waits for the pointer to leave. */
function foldEndpoints(mouse) {
  dropFold();
  const fold = () => { folding = null; if (ui.keepOpen) return; ui.epOpen = false; ui.plOpen = true; keepUi(); layout(); };
  if (!ui.epOpen || !mouse || !side.matches(":hover")) return fold();
  folding = fold;
  side.addEventListener("pointerleave", folding, { once: true });
}
let epHead, split, section, flow, count, keepBtn, epName, plHead, groupBtn, viewBtn;
function layout() {
  side.style.setProperty("--split", String(ui.split));
  side.dataset.ep = ui.epOpen ? "open" : "closed";
  side.dataset.pl = ui.plOpen ? "open" : "closed";
  epHead.setAttribute("aria-expanded", String(ui.epOpen));
  plHead.setAttribute("aria-expanded", String(ui.plOpen));
  split.setAttribute("aria-valuenow", String(Math.round(ui.split * 100)));
  keepBtn.setAttribute("aria-pressed", String(ui.keepOpen));
  keepBtn.title = keepBtn.ariaLabel = ui.keepOpen ? "The endpoint list stays open. Click to let it fold after you pick a payload" : "Keep the endpoint list open";
}
const setSplit = (v) => { ui.split = Math.min(0.75, Math.max(0.15, v)); ui.epOpen = ui.plOpen = true; layout(); };

export function buildPayloadPanel(aside) {
  side = aside;
  const list = side.querySelector(".side-list");
  epName = el("span", { class: "pl-cur ell" });
  epHead = el("button", { type: "button", class: "pl-h", onclick: () => { dropFold(); ui.epOpen = !ui.epOpen; if (!ui.epOpen) ui.plOpen = true; keepUi(); layout(); } },
    el("span", { class: "pl-caret" }, icon("chevron")), el("span", {}, "Endpoints"), epName);
  keepBtn = iconButton("keepopen", "Keep the endpoint list open", () => { dropFold(); ui.keepOpen = !ui.keepOpen; if (ui.keepOpen) ui.epOpen = true; keepUi(); layout(); });
  count = el("span", { class: "hint" });
  flow = el("div", { class: "pl-flow scroll", onscroll: hidePeek, onmouseleave: hidePeek });
  plHead = el("button", { type: "button", class: "pl-h", onclick: () => { ui.plOpen = !ui.plOpen; if (!ui.plOpen) ui.epOpen = true; keepUi(); layout(); } },
    el("span", { class: "pl-caret" }, icon("chevron")), el("span", {}, "Payloads"), count);
  groupBtn = iconButton("byNone", "Group payloads", () => openMenu(groupBtn,
    GROUP_BY.map(([id, label, ic]) => ({ label, icon: ic, checked: ui.group === id, run: () => { ui.group = id; keepUi(); drawControls(); drawPanel(); } }))), { "aria-haspopup": "menu", "aria-expanded": "false" });
  viewBtn = iconButton("viewCompact", "View", () => { ui.view = ui.view === "list" ? "compact" : "list"; keepUi(); drawControls(); drawPanel(); });
  section = el("section", { class: "pl-sec pl-only" }, el("div", { class: "pl-sec-h" }, plHead, groupBtn, viewBtn), flow);
  // Which chip ends up alone on a row depends on the width, and on the list being on screen at all.
  new ResizeObserver(() => fitChips()).observe(flow);
  drawControls();
  split = el("div", { class: "pl-split pl-only", role: "separator", "aria-orientation": "horizontal", tabindex: "0", title: "Drag to resize, or use the arrow keys",
    "aria-label": "Height of the endpoint list", "aria-valuemin": "15", "aria-valuemax": "75",
    onkeydown: (e) => { const d = e.key === "ArrowUp" ? -0.05 : e.key === "ArrowDown" ? 0.05 : 0; if (!d) return; e.preventDefault(); setSplit(ui.split + d); keepUi(); },
    onpointerdown: (e) => {
      e.preventDefault(); split.setPointerCapture(e.pointerId); split.classList.add("drag");
      const headH = side.querySelector(".side-head").getBoundingClientRect().bottom;
      const move = (ev) => setSplit((ev.clientY - headH) / (side.getBoundingClientRect().bottom - headH));
      split.addEventListener("pointermove", move);
      split.addEventListener("lostpointercapture", () => { split.removeEventListener("pointermove", move); split.classList.remove("drag"); keepUi(); }, { once: true });
    } });
  list.before(el("div", { class: "pl-row pl-only" }, epHead, keepBtn));
  side.append(split, section);
  layout();
  onTree(() => {
    if (!active()) return;
    if (indexSig !== null && indexSig !== countsNow()) refreshIndex();
    drawPanel();
    // Someone else (the AI, another window) added or removed a payload: fetch again, unless that would replace text being edited.
    if (P && !edit && countNow() !== items().length) loadSoon();
  });
}

/** The chips left by the days chosen and the search, the same rule the tree's numbers follow. */
function visible(chips) {
  const term = searchTerm();
  const endpointHit = (x) => { const c = collectionOf(x.collection), e = endpointOf(x.collection, x.endpoint); return !!c && !!e && endpointText(c, e).includes(term); };
  return filterChips(chips, { range: ui.range, term, fold: accentFold, endpointHit });
}

/** Each button shows the icon of what is on now; its tooltip says it in words. */
function drawControls() {
  const [, label, ic] = GROUP_BY.find(([id]) => id === ui.group) ?? GROUP_BY[0];
  const list = ui.view === "list";
  const show = (btn, name, title) => { btn.replaceChildren(icon(name)); btn.title = title; btn.setAttribute("aria-label", title); };
  show(groupBtn, ic, `Group payloads: ${label}`);
  groupBtn.classList.toggle("on", ui.group !== "none");
  show(viewBtn, list ? "viewList" : "viewCompact", list ? "View: one payload a row. Click for compact" : "View: compact. Click for one payload a row");
  flow.dataset.view = list ? "list" : "compact";
}

/** In the compact view a row is stretched to both edges, except a chip left alone on it. The last one is at least as wide as the row above starts. */
function fitChips() {
  if (!flow) return;
  for (const box of flow.querySelectorAll(".pl-group")) {
    const all = [...box.children];
    for (const c of all) { c.classList.remove("lone"); c.style.minWidth = ""; }
    if (ui.view === "list") continue;
    const tops = all.map((c) => c.offsetTop);
    all.forEach((c, i) => { if (tops.filter((t) => t === tops[i]).length === 1) c.classList.add("lone"); });
    const last = all.at(-1);
    if (!last?.matches(".lone[data-id]")) continue;
    const above = tops.filter((t) => t < tops.at(-1)).at(-1);
    const first = above === undefined ? null : all.find((c, i) => tops[i] === above && c.dataset.id);
    if (first) last.style.minWidth = `${first.getBoundingClientRect().width}px`;
  }
}

/** The text of one chip. Under a header naming a single day, a time needs no date; a list row also says when and what came back. */
function chipText(it, oneDay) {
  const at = sentAt(it);
  const time = at ? (oneDay ? clock(new Date(at)) : when(at)) : "";   // today needs no date, wherever the chip sits
  const name = it.kind === "history" && time ? time : it.name;
  if (ui.view !== "list") return [el("span", { class: "ell" }, name)];
  const note = it.kind === "history" || it.kind === "example" ? "" : time || "never run";
  return [el("span", { class: "ell pl-nm" }, name), el("span", { class: "pl-when" }, note), el("span", { class: "pl-code" }, it.last_run ? String(it.last_run.status || "–") : "–")];
}

/** `selected` is passed in: working it out reads the whole list, which must not happen once per chip. */
function chip(it, oneDay, selected) {
  const b = el("button", { type: "button", class: `pl-chip ${it.kind} ${tone(it.last_run)}`, "data-id": it.id, "aria-label": `${it.kind} ${it.name}${it.last_run ? `, ${answer(it.last_run)}` : ""}`, "aria-pressed": String(selected === it.id),
    onmouseenter: () => { if (matchMedia("(hover:hover)").matches) peekWait = setTimeout(() => showPeek(it, b), peek ? 0 : 150); },
    onmouseleave: () => clearTimeout(peekWait),
    onfocus: () => { if (b.matches(":focus-visible")) showPeek(it, b); }, onblur: hidePeek,
    onclick: (ev) => { hidePeek(); const mouse = ev.detail > 0 && matchMedia("(hover:hover)").matches; leaveThen(() => {
      pick(it.id); draw(); side.classList.remove("open");
      if (!ui.keepOpen) foldEndpoints(mouse);
    }); } }, icon({ example: "seal", history: "clock", saved: "person", execute: "play" }[it.kind]), ...chipText(it, oneDay));
  return b;
}

function drawPanel() {
  if (!active()) return;
  hidePeek();
  const s = scope(), e = !s && S.sel && endpointOf(S.sel.collection, S.sel.endpoint);
  epName.replaceChildren(...(s ? [s.folder || colLabel(collectionOf(s.collection))] : e ? [methodBadge(e.method), " ", e.id] : []));
  if (!P || P.key !== keyNow()) { count.textContent = ""; flow.replaceChildren(el("div", { class: "hint" }, keyNow() ? "Loading…" : "Select an endpoint.")); return; }
  const every = items(), any = every.length, shown = visible(every);
  const term = searchTerm();
  count.textContent = !any ? "" : shown.length < any ? `${shown.length} of ${any}` : String(any);   // "4 of 22" when a search or days narrow the list
  const legend = host?.querySelector(".pl-legend .hint");
  if (legend) legend.textContent = legend.textContent.replace(/· \d+ payload/, `· ${shown.length} payload`);
  const add = P.login || P.scope ? null : el("button", { type: "button", class: "pl-chip add", title: "New payload", "aria-label": "New payload", onclick: () => { side.classList.remove("open"); newPayload(); } }, icon("plus"));
  if (page.key !== P.key) page = { key: P.key, limit: PAGE };
  const current = edit ? null : picked();
  // The page of 300 counts chips in the order they are shown; a header counts all of its group.
  const groups = groupChips(shown, ui.group);
  const order = groups.flatMap((g) => g.items);
  page.limit = pageLimit(page.limit, current ? order.findIndex((x) => x.id === current.id) : -1);
  const drawn = new Set(order.slice(0, page.limit));
  const more = drawn.size < order.length ? el("button", { type: "button", class: "pl-chip more", onclick: () => { loadMore(); flow.querySelectorAll(".pl-chip[data-id]")[drawn.size]?.focus(); } },
    "Load more", el("span", { class: "hint" }, String(order.length - drawn.size))) : null;
  const headed = ui.group !== "none";
  const selected = edit && !edit.id ? null : (current ?? picked())?.id;
  const boxes = groups.flatMap((g) => {
    const chips = g.items.filter((x) => drawn.has(x)).map((x) => chip(x, g.oneDay, selected));
    if (!chips.length) return [];
    return [...(g.label ? [el("div", { class: "pl-gh", role: "heading", "aria-level": "3" }, el("span", {}, g.label), el("em", {}, String(g.items.length)))] : []),
      el("div", { class: "pl-group" }, ...chips)];
  });
  // "New payload" leads the list; above the headers when there are some.
  if (add) { if (headed || !boxes.length) boxes.unshift(el("div", { class: "pl-group" }, add)); else boxes[0].prepend(add); }
  flow.replaceChildren(...boxes, ...(more ? [more] : []),
    ...(shown.length ? [] : [el("div", { class: "hint pl-none" }, P.login ? "A login endpoint has no payloads." : any ? "Nothing matches the filters." : P.scope ? "No payloads under here yet." : "Run this endpoint in API Docs, or save a payload there.")]));
  fitChips();
}

function loadMore() { page.limit += PAGE; drawPanel(); }

// ---------- the arrow keys move the selection ----------
let drawSoonTimer = 0;
/** A held key passes many chips: the list follows each one, the page is drawn once they stop. */
const drawMainSoon = () => { clearTimeout(drawSoonTimer); drawSoonTimer = setTimeout(drawMain, 90); };
function onArrow(e) {
  if (!active() || !P || edit || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !/^Arrow(Left|Right|Up|Down)$/.test(e.key)) return;
  // Only from the list itself or from nothing in particular: an editor, a search box, the calendar and the split keep their own arrows.
  if (e.target !== document.body && !flow.contains(e.target)) return;
  if (!flow.offsetParent || document.querySelector('.overlay, [role="menu"]')) return;
  let chips = [...flow.querySelectorAll(".pl-chip[data-id]")];
  const from = chips.findIndex((c) => c.getAttribute("aria-pressed") === "true");
  if (from < 0) return;   // nothing is selected, so the key is not ours
  e.preventDefault();
  let to = neighbour(chips.map((c) => c.getBoundingClientRect()), from, e.key);
  if (to === null && (e.key === "ArrowRight" || e.key === "ArrowDown") && flow.querySelector(".pl-chip.more")) {
    loadMore();
    chips = [...flow.querySelectorAll(".pl-chip[data-id]")];
    to = neighbour(chips.map((c) => c.getBoundingClientRect()), from, e.key);
  }
  if (to === null) return;
  hidePeek();
  chips[from].setAttribute("aria-pressed", "false");
  chips[to].setAttribute("aria-pressed", "true");
  pick(chips[to].dataset.id);
  chips[to].focus({ preventScroll: true });
  chips[to].scrollIntoView({ block: "nearest" });
  drawMainSoon();
}
addEventListener("keydown", onArrow);

// ---------- middle of the page ----------
export function renderPayloads(root) {
  if (indexSig === null) refreshIndex();
  host = root;
  if (!keyNow()) { P = null; root.replaceChildren(el("div", { class: "empty" }, "Select an endpoint on the left to see its payloads.")); drawPanel(); return; }
  if (P?.key !== keyNow()) { edit = null; P = null; root.replaceChildren(el("div", { class: "empty" }, "Loading…")); drawPanel(); }
  else draw();
  loadSoon();
}

function saveSlot(main, more) {
  return el("span", { class: "pl-save" }, main, more);
}

function drawMain() {
  if (!host || !active() || !P) return;
  const it = edit ? null : picked();
  const actions = el("span", { class: "row pl-acts ep-actions" });
  const body = el("div", { class: "pl-body" });
  const view = el("section", { class: "pl-card pl-view" });
  const scrolled = host.querySelector(".pl-body")?.scrollTop ?? 0;
  host.replaceChildren(body);
  sweepEditors(); editor = null;

  if (P.login) { view.append(el("div", { class: "empty" }, "A login endpoint has no payloads: its request holds a password, which is never stored.")); return body.append(view); }
  if (P.problems.length) body.append(el("div", { class: "chip fail", style: "height:auto;white-space:normal;border-radius:6px" }, P.problems.join("; ")));
  body.append(calendarFor(it), view);
  if (!edit && !it) return view.append(el("div", { class: "empty" }, items().length ? "Nothing matches the filters." : P.scope ? "No payloads under here yet." : "Add a payload with +, or run this endpoint in API Docs."));

  const line = el("div", { class: "row pl-vhead" });
  const holder = el("div", { class: "pl-editor" });
  // Whose endpoint the text belongs to: in a collection or folder view that is not the one the page is on.
  const owner = edit ? edit.owner : it;
  // While editing, what ran stays in sight: the status and the runs are those of the payload being changed (a draft has none).
  const shownNow = edit ? items().find((x) => x.kind === "saved" && x.id === `${edit.owner.endpoint}/${edit.id}`) : it;
  view.append(line, holder);
  if (shownNow) { const runs = runList(shownNow); if (runs) view.append(runs); }
  let sync = () => {};
  const code = codeFor(owner);
  let mine = null;
  const judge = () => code.judge(mine, !!edit);
  const judgeSoon = debounce(judge, 350);

  if (edit) {
    const name = edit.id ? el("input", { class: "pl-name", value: edit.name, "aria-label": "Name", oninput: (e) => { edit.name = e.target.value; sync(); } }) : el("b", {}, edit.source ? edit.name : "New payload");
    line.append(...[name, P.scope ? el("span", { class: "hint mono" }, edit.owner.endpoint) : null, shownNow ? statusChip(shownNow) : null, el("span", { class: "hint ell" }, shownNow ? about(shownNow) : "not saved yet"), el("span", { class: "chip warn" }, "editing"), el("span", { class: "grow" }), actions].filter(Boolean));
    const main = el("button", { type: "button", class: "primary commit pl-commit", onclick: () => save() }, "Save");
    const more = edit.id ? el("button", { type: "button", class: "primary pl-more", title: "More ways to save", "aria-label": "More ways to save", "aria-haspopup": "menu", "aria-expanded": "false",
      onclick: () => openMenu(more, [{ label: "Save", run: () => save() }, { label: "Save as new…", run: () => save(true) }]) }, icon("chevron")) : null;
    actions.append(saveSlot(main, more ?? ""), iconButton("x", "Cancel editing", () => { stopEditing(); draw(); }));
    sync = () => {
      const p = parsed(edit.text);
      const why = p.error ?? (edit.id && !dirty() ? "No changes to save" : "");
      main.disabled = !!why; main.title = why || "Save";
      if (more) { more.disabled = !!why; more.title = why || "More ways to save"; }
      judgeSoon();
    };
  } else {
    viewHead(line, actions, it);
  }

  const env = envOf(collectionOf(owner.collection));
  const { ready } = code;
  const actions_ = edit ? payloadTools({
    example: async () => (await ready).example(), blank: async () => (await ready).skeleton(true), last: async () => (await ready).lastPayload(),
    set: (v) => mine.set(JSON.stringify(v, null, 2)), say: (m) => { mine.setStatus(m, "error"); setTimeout(judge, 4000); }, envName: env?.name,
  }) : [];
  editor = mine = createEditor(holder, {
    doc: edit ? edit.text : JSON.stringify(it.request, null, 2), readOnly: !edit, actions: actions_, status: (!edit && judged.get(textKey(it))?.text) || "Valid JSON.",
    onChange: (v) => { if (edit) { edit.text = v; sync(); } },
  });
  // Only an editor being typed in takes a watched value: the Watch panel's Use must never change a payload that is just being read.
  if (edit) {
    const at = { collection: owner.collection, endpoint: owner.endpoint, env: env?.id };
    attachWatchTools(mine, { root: "request", ...at, suggest: true });
    mine.onCleanup(W.setTarget({ ...at, editor: mine, typeOf: (path) => code.runner?.typeOf(path) }));
  }
  holder.addEventListener("keydown", (e) => { if (edit && (e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); save(); } });
  sync();
  judge();
  pinsDrawn = pinKey();
  if (!edit) { const hit = pinHit(editor.value, pins()); if (hit) editor.markLine(hit.line); }   // never while typing
  body.scrollTop = scrolled;
}

const textKey = (it) => `${it.collection}/${it.endpoint}\n${JSON.stringify(it.request)}`;

/** The check API Docs runs on a payload, against the endpoint the text belongs to. */
function codeFor(owner) {
  const code = { runner: null };
  code.ready = defOf(owner.collection, owner.endpoint).then((ep) => (code.runner = createRunner({ collection: owner.collection, ep })));
  code.judge = async (ed, editing) => {
    const r = await code.ready.catch(() => null);
    if (!ed || !ed.host.isConnected) return;
    const p = parsed(ed.value);
    ed.invalid(!!p.error);
    if (p.error) return ed.setStatus(editing ? `${p.error} It cannot be saved yet.` : p.error, "error");
    // A form body is JSON here, not the inputs API Docs shows, so there is nothing more to say about it.
    if (!r || r.useForm) return ed.setStatus("Valid JSON.");
    // API Docs keeps headers in rows of their own; a saved payload carries them beside the rest, so they are not shown to its check.
    const { headers, ...rest } = p.value;
    await r.judge({ value: JSON.stringify(rest), invalid: (on) => ed.invalid(on), setStatus: (text, tone) => {
      if (!editing) judged.set(`${owner.collection}/${owner.endpoint}\n${JSON.stringify(p.value)}`, { text });
      ed.setStatus(text, tone);
    } });
  };
  return code;
}

/** The title line of a payload that is being read, with its actions. */
function viewHead(line, actions, it) {
  line.append(...[el("b", { class: "ell" }, titleOf(it)), P.scope ? el("span", { class: "hint mono" }, it.endpoint) : null, statusChip(it), el("span", { class: "hint ell" }, about(it)), el("span", { class: "grow" }), actions].filter(Boolean));
  actions.append(...[
    iconButton("toDocs", "Open in API Docs", () => openInDocs(it)),
    it.kind === "saved" ? iconButton("edit", "Edit", () => startEditing(it)) : null,
    iconButton("clone", "Clone", () => clone(it)),
    it.kind !== "example" ? iconButton("trash", "Delete", () => (it.kind === "saved" ? remove(it) : removeHistory(it)), { class: "icon del" }) : null,
  ].filter(Boolean));
}

/** The calendar above the payload. Choosing days narrows the chips; editing is asked about first, as anything that replaces the text is. */
function calendarFor(it) {
  const all = items();
  const change = (then, refocus) => leaveThen(() => { then(); keepUi(); draw(); if (refocus) host.querySelector(refocus)?.focus({ preventScroll: true }); });
  const what = P.scope
    ? el("span", { class: "pl-what" }, el("strong", {}, P.folder || colLabel(collectionOf(P.collection))), el("span", { class: "hint" }, `${P.folder ? "folder" : "collection"} · ${P.sources.length} endpoint${P.sources.length === 1 ? "" : "s"}`))
    : el("span", { class: "pl-what" }, methodBadge(P.ep.method), el("strong", { class: "mono" }, P.ep.path));
  return calendar({
    what, days: usedDays(all), range: ui.range ?? null, expanded: !!ui.cal, keepDays: P.keepDays,
    shown: it ? it.last_run?.at ?? it.updated_at : undefined, count: visible(all).length,
    onToggle: () => change(() => { ui.cal = !ui.cal; }, ".pl-caltoggle"),
    onRange: (range, refocus) => change(() => { ui.range = range; keepUi(); refreshTree(); }, refocus),   // the tree counts by these days too
  });
}

function draw() { drawPanel(); drawMain(); }

// A pin set or moved in the Watch panel changes which line is washed.
W.onWatches(() => { if (active() && P && !edit && pinKey() !== pinsDrawn) draw(); });

// Runs made meanwhile (by your AI, or in another window) show when the person comes back to the window.
addEventListener("focus", () => { if (active() && P && !edit) { refreshIndex(); loadSoon(); } });

// Leaving the tab drops what belongs to it; the question about unsaved edits was asked before we get here.
onView(() => { if (!active()) { dropFold(); edit = null; P = null; indexSig = null; defs = new Map(); hidePeek(); } });
