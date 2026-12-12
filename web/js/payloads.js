/**
 * The Payloads tab: the requests kept for one endpoint. The list sits under the endpoint tree in the left panel, the chosen one is shown
 * (and edited) in the middle. Besides the saved ones it lists what runs actually sent (history) and the examples written in the endpoint
 * file, both read only.
 */
import { el, api, toast, icon, iconButton, store, accentFold } from "./dom.js";
import { openModal, confirmRemove } from "./modal.js";
import { openMenu } from "./popmenu.js";
import { createEditor, sweepEditors } from "./editor.js";
import { createRunner, loadDraft, differsFromDraft } from "./runner.js";
import { methodBadge } from "./sidebar.js";
import { setPayloadNames } from "./payload-index.js";
import { S, onView, onTree, reload, setLeaveCheck, endpointOf, refreshAll } from "./state.js";

const KEYS = ["path_params", "query", "headers", "body"];
const ui = { split: 1 / 3, keepOpen: false, epOpen: true, plOpen: true, ...store.get("payload.ui", {}) };
const keepUi = () => store.set("payload.ui", ui);
const picks = store.get("payload.sel", {});

let side = null, host = null;          // the left panel, and the middle of the page while this tab is up
let P = null;                          // { key, collection, id, ep, data } of the endpoint on screen
let edit = null;                       // { id, hash, name, was, text, original, note, tags } while editing
let editor = null;
let namesRead = false;                 // read on opening the tab, and after a save or delete

// ---------- data ----------
const q = (o) => new URLSearchParams(o).toString();
const active = () => S.section === "payloads";
const keyOf = (sel) => (sel ? `${sel.collection}/${sel.endpoint}` : "");

async function refreshNames() { try { setPayloadNames(await api("/api/ui/payload-names")); } catch { /* the search then matches endpoints only */ } }

async function load() {
  const sel = S.sel, key = keyOf(sel);
  if (!sel) { P = null; return draw(); }
  const [source, data] = await Promise.all([
    api(`/api/ui/endpoint?${q({ collection: sel.collection, id: sel.endpoint })}`),
    api(`/api/ui/payloads?${q({ collection: sel.collection, endpoint: sel.endpoint })}`),
  ]);
  if (keyOf(S.sel) !== key || !active()) return;   // the person moved on while we waited
  if (P?.key !== key) edit = null;
  P = { key, collection: sel.collection, id: sel.endpoint, ep: source.endpoint, data };
  draw();
}
const loadSoon = () => load().catch((e) => { P = null; host?.replaceChildren(el("div", { class: "empty" }, e.message)); });

const MANY = 60;                        // chips drawn before "show all"
let showAll = "";                       // the endpoint whose list was opened in full
function when(at) {
  const d = new Date(at), time = d.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${time.slice(0, 5)}`;
}
const tone = (run) => (!run ? "" : run.status === 0 || run.status >= 500 ? "bad" : run.status >= 400 ? "warn" : "good");
const answer = (run) => (run.status ? `answered ${run.status}` : "got no answer");
const by = (run) => (run.actor === "agent" ? "your AI" : "you");
const lastUse = (it) => [it.last_run?.at, it.updated_at].filter(Boolean).sort().pop() ?? "";
const about = (it) => {
  if (it.kind === "example") return "Example written in the endpoint file (change it in API Docs, or clone it here)";
  const ran = it.last_run ? `${when(it.last_run.at)} · ${it.last_run.env} · ${answer(it.last_run)} · sent by ${by(it.last_run)}` : "";
  if (it.kind === "history") return `${it.last_run.env} · ${answer(it.last_run)} · sent by ${by(it.last_run)} · ${it.runs} run${it.runs === 1 ? "" : "s"}`;   // the name beside it is the time
  return `saved by ${it.saved_by === "ai" ? "your AI" : "you"} ${when(it.updated_at)} · ${ran ? `last run ${ran}` : "not run yet"}`;
};

/** Saved payloads and history together, most recently used on top, then the file's examples. */
function items() {
  if (!P) return [];
  const ex = P.data.examples;
  return [
    ...[
      ...P.data.payloads.map((p) => ({ ...p, kind: "saved" })),
      ...P.data.history.map((h) => ({ ...h, id: `history:${h.id}`, entry: h.id, kind: "history", name: when(h.last_run.at) })),
    ].sort((a, b) => lastUse(b).localeCompare(lastUse(a))),
    ...ex.map((request, i) => ({ id: `example:${i}`, kind: "example", name: ex.length > 1 ? `Example ${i + 1}` : "Example", request })),
  ];
}
const picked = () => { const list = items(); return list.find((x) => x.id === picks[P?.key]) ?? list[0]; };
const pick = (id) => { picks[P.key] = id; store.set("payload.sel", picks); };

// ---------- unsaved edits ----------
const dirty = () => !!edit && (edit.text !== edit.original || edit.name !== edit.was);
const askDiscard = () => new Promise((resolve) => confirmRemove({
  title: "Discard unsaved changes?", action: "Discard", keep: "Keep editing",
  text: "Your changes to this payload are dropped. Saved payloads are not touched.",
  run: () => { edit = null; setLeaveCheck(null); resolve(true); }, onKeep: () => resolve(false),
}));
function stopEditing() { edit = null; setLeaveCheck(null); }
/** Anything that would replace the text on screen goes through here first. */
async function leaveThen(then) {
  if (dirty() && !(await askDiscard())) return;
  stopEditing(); then();
}
function startEditing(from) {
  const text = JSON.stringify(from.request, null, 2);
  edit = { id: from.id, hash: from.hash, name: from.name, was: from.name, note: from.note, tags: from.tags, text, original: from.id ? text : "", source: from.source };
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
  const r = await api("/api/ui/payload/save", { collection: P.collection, endpoint: P.id, ...body });
  stopEditing(); pick(r.id);
  await reload({ force: true }); await refreshNames(); await load();
  toast("Payload saved", "ok");
}

function askName(initial, then) {
  const name = el("input", { value: initial, placeholder: "e.g. Name only", autocomplete: "off", "aria-label": "Name" });
  const err = el("div", { class: "chip fail hidden", style: "height:auto;white-space:normal;border-radius:6px" });
  const save = async (close) => {
    if (!name.value.trim()) return name.focus();
    try { await then(name.value.trim()); close(); } catch (e) { err.textContent = e.message; err.classList.remove("hidden"); }
  };
  openModal({
    title: "Save payload",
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
  startEditing({ name: "", request: Object.fromEntries(Object.entries(skeleton).filter(([, v]) => v !== undefined)) });
});
// A history entry has no name of its own, so its copy starts as a new payload.
const clone = (it) => leaveThen(() => startEditing(it.kind === "history" ? { name: "", request: it.request } : { name: `${it.name} copy`, request: it.request, note: it.note, tags: it.tags, source: it.id }));

function removeHistory(it) {
  confirmRemove({
    title: "Delete from history?", action: "Delete", keep: "Keep it",
    text: `This request and ${it.runs === 1 ? "its run" : `all ${it.runs} runs of it`} are removed for good, not moved to .trash. Saved payloads stay; one with the same content no longer shows as run. Run results are not touched.`,
    run: async () => {
      try {
        await api("/api/ui/history/delete", { collection: P.collection, endpoint: P.id, id: it.entry });
        await reload({ force: true }); await load();
        toast("Deleted from history", "ok");
      } catch (e) { toast(e.message, "fail"); }
    },
  });
}

async function openInDocs(it) {
  const runner = createRunner({ collection: P.collection, ep: P.ep });
  // What the person typed in API Docs and has not sent is theirs: it is never replaced without asking.
  if (differsFromDraft({ collection: P.collection, endpoint: P.id, env: runner.env, request: it.request, form: runner.useForm ?? false })) {
    const ok = await new Promise((resolve) => confirmRemove({
      title: "Replace your text in API Docs?", action: "Replace", keep: "Keep mine",
      text: "API Docs already holds other text for this endpoint. Loading this payload replaces it.", run: () => resolve(true), onKeep: () => resolve(false),
    }));
    if (!ok) return;
  }
  loadDraft({ collection: P.collection, endpoint: P.id, env: runner.env, request: it.request, form: runner.useForm ?? false });
  document.querySelector('nav.tabs [data-tab="docs"]')?.click();
  toast("Payload loaded", "ok");
}

function remove(it) {
  confirmRemove({
    title: "Delete payload?", action: "Delete", keep: "Keep it",
    text: `"${it.name}" is moved to .trash in the workspace and deleted from there after 30 days. The endpoint and its other payloads are not touched.`,
    run: async () => {
      try {
        await api("/api/ui/payload/delete", { collection: P.collection, endpoint: P.id, id: it.id });
        await reload({ force: true }); await refreshNames(); await load();
        toast("Payload deleted", "ok");
      } catch (e) { toast(e.message, "fail"); }
    },
  });
}

// ---------- the large preview of a chip, over the middle of the page ----------
let peek = null, peekWait = 0;
function hidePeek() { clearTimeout(peekWait); peek?.remove(); peek = null; }
function showPeek(it, chip) {
  hidePeek();
  if (!host || getComputedStyle(side).position === "fixed") return;   // the narrow drawer covers the page
  const r = host.getBoundingClientRect(), c = chip.getBoundingClientRect();
  peek = el("div", { class: "pl-peek" },
    el("div", { class: "pl-peek-head" }, el("b", { class: "ell" }, it.name), el("span", { class: "hint" }, about(it))),
    it.note ? el("div", { class: "hint" }, it.note) : null,
    el("pre", { class: "mono" }, JSON.stringify(it.request, null, 2)));
  const arrow = el("div", { class: "pl-arrow" });
  peek.append(arrow);
  document.body.append(peek);
  Object.assign(peek.style, { left: `${r.left + 12}px`, width: `${r.width - 24}px`, top: `${r.top + 8}px`, maxHeight: `${innerHeight - r.top - 20}px` });
  arrow.style.top = `${Math.max(12, Math.min(peek.offsetHeight - 16, c.top + c.height / 2 - r.top - 8 - 6))}px`;
}
addEventListener("keydown", (e) => { if (e.key === "Escape") hidePeek(); });

// ---------- left panel ----------
let epHead, split, section, flow, count, keepBtn, epName;
function layout() {
  side.style.setProperty("--split", String(ui.split));
  side.dataset.ep = ui.epOpen ? "open" : "closed";
  side.dataset.pl = ui.plOpen ? "open" : "closed";
  epHead.setAttribute("aria-expanded", String(ui.epOpen));
  section.firstChild.setAttribute("aria-expanded", String(ui.plOpen));
  split.setAttribute("aria-valuenow", String(Math.round(ui.split * 100)));
  keepBtn.setAttribute("aria-pressed", String(ui.keepOpen));
  keepBtn.title = keepBtn.ariaLabel = ui.keepOpen ? "The endpoint list stays open. Click to fold it when you pick a payload" : "Keep the endpoint list open";
}
const setSplit = (v) => { ui.split = Math.min(0.75, Math.max(0.15, v)); ui.epOpen = ui.plOpen = true; layout(); };

export function buildPayloadPanel(aside) {
  side = aside;
  const list = side.querySelector(".side-list");
  epName = el("span", { class: "pl-cur ell" });
  epHead = el("button", { type: "button", class: "pl-h", onclick: () => { ui.epOpen = !ui.epOpen; if (!ui.epOpen) ui.plOpen = true; keepUi(); layout(); } },
    el("span", { class: "pl-caret" }, icon("chevron")), el("span", {}, "Endpoints"), epName);
  keepBtn = iconButton("keepopen", "Keep the endpoint list open", () => { ui.keepOpen = !ui.keepOpen; if (ui.keepOpen) ui.epOpen = true; keepUi(); layout(); });
  count = el("span", { class: "hint" });
  flow = el("div", { class: "pl-flow scroll", onscroll: hidePeek, onmouseleave: hidePeek });
  const plHead = el("button", { type: "button", class: "pl-h", onclick: () => { ui.plOpen = !ui.plOpen; if (!ui.plOpen) ui.epOpen = true; keepUi(); layout(); } },
    el("span", { class: "pl-caret" }, icon("chevron")), el("span", {}, "Payloads"), count);
  section = el("section", { class: "pl-sec pl-only" }, plHead, flow);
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
    drawPanel();
    // Someone else (the AI, another window) added or removed a payload: fetch again, unless that would replace text being edited.
    if (P && !edit && (endpointOf(P.collection, P.id)?.payloads ?? 0) !== items().length) loadSoon();
  });
}

function chip(it) {
  const b = el("button", { type: "button", class: `pl-chip ${it.kind} ${tone(it.last_run)}`, "aria-label": `${it.kind} ${it.name}${it.last_run ? `, ${answer(it.last_run)}` : ""}`, "aria-pressed": String(picked()?.id === it.id && !(edit && !edit.id)),
    onmouseenter: () => { if (matchMedia("(hover:hover)").matches) peekWait = setTimeout(() => showPeek(it, b), peek ? 0 : 150); },
    onmouseleave: () => clearTimeout(peekWait),
    onfocus: () => { if (b.matches(":focus-visible")) showPeek(it, b); }, onblur: hidePeek,
    onclick: () => { hidePeek(); leaveThen(() => {
      pick(it.id); draw(); side.classList.remove("open");
      if (!ui.keepOpen) { ui.epOpen = false; ui.plOpen = true; keepUi(); layout(); }
    }); } }, icon({ example: "seal", history: "clock", saved: "person" }[it.kind]), el("span", { class: "ell" }, it.name));
  return b;
}

function drawPanel() {
  if (!active()) return;
  hidePeek();
  const e = S.sel && endpointOf(S.sel.collection, S.sel.endpoint);
  epName.replaceChildren(...(e ? [methodBadge(e.method), " ", e.id] : []));
  if (!P || P.key !== keyOf(S.sel)) { count.textContent = ""; flow.replaceChildren(el("div", { class: "hint" }, S.sel ? "Loading…" : "Select an endpoint.")); return; }
  const all = items();
  // A search that found this endpoint shows all of it; one that only a payload matches narrows the list to those.
  const term = accentFold(S.q.trim());
  const epHit = !term || !e || accentFold(`${e.id} ${e.method} ${e.path} ${e.summary ?? ""}`).includes(term);
  const shown = epHit ? all : all.filter((x) => accentFold(x.name).includes(term));
  count.textContent = all.length ? String(all.length) : "";   // every chip, like the number on the row
  const add = P.data.login ? null : el("button", { type: "button", class: "pl-chip add", title: "New payload", "aria-label": "New payload", onclick: () => { side.classList.remove("open"); newPayload(); } }, icon("plus"));
  const cut = shown.length > MANY && showAll !== P.key && !term ? shown.slice(0, MANY) : shown;
  const more = cut.length < shown.length ? el("button", { type: "button", class: "pl-chip", onclick: () => { showAll = P.key; drawPanel(); } }, `Show all ${shown.length}`) : null;
  flow.replaceChildren(...[add, ...cut.map(chip), more].filter(Boolean),
    ...(shown.length ? [] : [el("div", { class: "hint" }, P.data.login ? "A login endpoint has no payloads." : all.length ? "Nothing matches the search." : "No payloads yet. Add one with +.")]));
}

// ---------- middle of the page ----------
export function renderPayloads(root) {
  if (!namesRead) { namesRead = true; refreshNames().then(() => refreshAll()); }
  host = root;
  if (!S.sel) { P = null; root.replaceChildren(el("div", { class: "empty" }, "Select an endpoint on the left to see its payloads.")); drawPanel(); return; }
  if (P?.key !== keyOf(S.sel)) { edit = null; P = null; root.replaceChildren(el("div", { class: "empty" }, "Loading…")); drawPanel(); }
  else draw();
  loadSoon();
}

function saveSlot(main, more) {
  return el("span", { class: "pl-save" }, main, more);
}

function drawMain() {
  if (!host || !active() || !P) return;
  const it = edit ? null : picked();
  const title = el("div", { class: "title" }, methodBadge(P.ep.method), el("h2", { class: "ell" }, P.ep.path), el("span", { class: "hint mono ell" }, P.id));
  const actions = el("div", { class: "ep-actions" });
  const body = el("div", { class: "pl-body" });
  host.replaceChildren(el("div", { class: "ep-head" }, title, actions), body);
  sweepEditors(); editor = null;

  if (P.data.login) return body.append(el("div", { class: "empty" }, "A login endpoint has no payloads: its request holds a password, which is never stored."));
  if (P.data.problems.length) body.append(el("div", { class: "chip fail", style: "height:auto;white-space:normal;border-radius:6px" }, P.data.problems.join("; ")));
  if (!edit && !it) return body.append(el("div", { class: "empty" }, "Add a payload with + on the left, or save one your AI can reuse."));

  const status = el("div", { class: "hint pl-status", role: "status" });
  const line = el("div", { class: "row pl-line" });
  const holder = el("div", { class: "pl-editor" });
  body.append(line, holder, status);
  let sync = () => {};

  if (edit) {
    const name = edit.id ? el("input", { class: "pl-name", value: edit.name, "aria-label": "Name", oninput: (e) => { edit.name = e.target.value; sync(); } }) : el("b", {}, edit.source ? edit.name : "New payload");
    line.append(name, el("span", { class: "chip warn" }, "editing"));
    const main = el("button", { type: "button", class: "primary commit pl-commit", onclick: () => save() }, "Save");
    const more = edit.id ? el("button", { type: "button", class: "primary pl-more", title: "More ways to save", "aria-label": "More ways to save", "aria-haspopup": "menu", "aria-expanded": "false",
      onclick: () => openMenu(more, [{ label: "Save", run: () => save() }, { label: "Save as new…", run: () => save(true) }]) }, icon("chevron")) : null;
    actions.append(saveSlot(main, more ?? ""), iconButton("x", "Cancel editing", () => { stopEditing(); draw(); }));
    sync = () => {
      const p = parsed(edit.text);
      const why = p.error ?? (edit.id && !dirty() ? "No changes to save" : "");
      main.disabled = !!why; main.title = why || "Save";
      if (more) { more.disabled = !!why; more.title = why || "More ways to save"; }
      status.textContent = p.error ?? "";
      status.classList.toggle("bad", !!p.error);
    };
  } else {
    line.append(el("b", { class: "ell" }, it.kind === "history" ? `Sent ${it.name}` : it.name), el("span", { class: "hint" }, about(it)));
    actions.append(...[
      iconButton("toDocs", "Open in API Docs", () => openInDocs(it)),
      it.kind === "saved" ? iconButton("edit", "Edit", () => startEditing(it)) : null,
      iconButton("clone", "Clone", () => clone(it)),
      it.kind !== "example" ? iconButton("trash", "Delete", () => (it.kind === "saved" ? remove(it) : removeHistory(it)), { class: "icon del" }) : null,
    ].filter(Boolean));
  }

  editor = createEditor(holder, {
    doc: edit ? edit.text : JSON.stringify(it.request, null, 2), readOnly: !edit,
    onChange: (v) => { if (edit) { edit.text = v; sync(); } },
  });
  holder.addEventListener("keydown", (e) => { if (edit && (e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); save(); } });
  sync();
}

function draw() { drawPanel(); drawMain(); }

// Runs made meanwhile (by your AI, or in another window) show when the person comes back to the window.
addEventListener("focus", () => { if (active() && P && !edit) loadSoon(); });

// Leaving the tab drops what belongs to it; the question about unsaved edits was asked before we get here.
onView(() => { if (!active()) { edit = null; P = null; namesRead = false; hidePeek(); } });
