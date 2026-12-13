import { el, icon, store, toast } from "./dom.js";
import { leaves } from "./jsontree.js";
import { prettyLoose } from "./prettyjson.js";

const CM = () => window.CM;
const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

// One switch for every editor on the page: icons only, or icons with their names. Remembered between visits.
const setLabels = (on) => { document.documentElement.dataset.editorLabels = on ? "1" : "0"; store.set("editorLabels", on); };
document.documentElement.dataset.editorLabels = store.get("editorLabels", false) ? "1" : "0";

/**
 * A JSON (or plain text) editor with its own tools inside the text area, top right: the actions the caller passes,
 * undo, redo, format and find (find opens in place of the tools and can grow a replace row).
 * `actions`: [{ icon, label, title, run(editor, button), editOnly, keepFocus }]. `status` is one muted line along the bottom edge.
 */
export function createEditor(parent, { doc = "", readOnly = false, json = true, lint, formatCut = false, formatButton = true, onChange, maxHeight, actions = [], status, statusExtra, download, onCursor, onDestroy } = {}) {
  const { EditorView, EditorState, Compartment, basicSetup, json: jsonLang, linter, jsonParseLinter, lintGutter, HighlightStyle, syntaxHighlighting, tags } = CM();
  const theme = EditorView.theme({
    "&": { backgroundColor: "var(--code-bg)", color: "var(--text)" },
    ".cm-content": { caretColor: "var(--text)" },
    // The default caret is black, which vanishes on the dark editor. Draw it in the text colour, a little thicker.
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text)", borderLeftWidth: "2px" },
    ".cm-gutters": { backgroundColor: "var(--code-bg)", color: "var(--muted)", border: "0" },
    ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "color-mix(in srgb, var(--accent) 8%, transparent)" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "color-mix(in srgb, var(--accent) 42%, transparent) !important" },
    ".cm-foldPlaceholder": { backgroundColor: "var(--panel)", border: "1px solid var(--border)", color: "var(--muted)" },
  });
  const highlight = syntaxHighlighting(HighlightStyle.define([
    { tag: tags.propertyName, color: "var(--syn-key)" }, { tag: tags.string, color: "var(--syn-str)" },
    { tag: [tags.number], color: "var(--syn-num)" }, { tag: [tags.bool, tags.null], color: "var(--syn-kw)" },
    { tag: tags.punctuation, color: "var(--muted)" },
  ]));
  const host = el("div", { class: "cm-host" + (readOnly ? " ro" : "") });
  if (maxHeight) host.style.setProperty("--cm-max", maxHeight + "px");
  parent.append(host);
  // The JSON path under the cursor, reported shortly after the cursor settles. It reads the syntax tree CodeMirror already keeps, so it costs a walk up a few parents.
  let cursorTimer = null, entry = null;
  const cursorSoon = (state) => { clearTimeout(cursorTimer); cursorTimer = setTimeout(() => onCursor(pathAt(state, state.selection.main.head)), 120); };
  const cleanups = [];
  const subs = new Set();   // callbacks for anything that draws on top of the text (see api.subscribe)
  const lock = new Compartment();
  const lockExt = (ro) => [EditorState.readOnly.of(ro), EditorView.editable.of(!ro)];
  const exts = [CM().search({ top: true, createPanel: (v) => findPanel(v, host) }), basicSetup, theme, highlight, lock.of(lockExt(readOnly)),
    EditorView.updateListener.of((u) => { if (u.docChanged) onChange?.(view.state.doc.toString()); if (u.docChanged || u.transactions.length) drawHistory(); if (u.docChanged || u.selectionSet || u.viewportChanged || u.geometryChanged || u.focusChanged) for (const f of subs) f(u); if (onCursor && u.selectionSet) cursorSoon(u.state); })];
  // An empty box means "nothing here", not a syntax error.
  // json: true or false, or "auto" (colours and folding when the text starts with { or [). A viewer colours and folds but does not lint by default,
  // so a response that was cut off, or one with extra text around it, shows no error markers: it is shown exactly as it came.
  const asJson = json === "auto" ? /^\s*[\[{]/.test(doc) : !!json;
  if (asJson) exts.push(jsonLang());
  if (asJson && (lint ?? !readOnly)) exts.push(linter((v) => (v.state.doc.length === 0 ? [] : jsonParseLinter()(v))), lintGutter());
  const view = new EditorView({ state: EditorState.create({ doc, extensions: exts }), parent: host });

  const api = {
    host, view,
    get value() { return view.state.doc.toString(); },
    /** Replaces the text. `history: false` keeps the swap out of Undo, for resets that are not the user's edits. */
    set(v, { history = true } = {}) { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: v }, ...(history ? {} : { annotations: CM().Transaction.addToHistory.of(false) }) }); },
    /** Pretty-prints. Returns false when the text is not valid JSON, and leaves it alone. A viewer opted in with formatCut also formats text that was cut off. */
    format() {
      try { api.set(JSON.stringify(JSON.parse(api.value), null, 2)); return true; } catch { /* not whole JSON */ }
      if (!formatCut) return false;
      const t = prettyLoose(api.value);
      if (t === null) return false;
      api.set(t); return true;
    },
    search() { CM().openSearchPanel(view); },
    parsed() { try { return { ok: true, value: JSON.parse(api.value) }; } catch (e) { return { ok: false, error: e.message }; } },
    invalid(on) { host.classList.toggle("invalid", on); },
    setStatus(t, tone) { statusText.textContent = t ?? ""; statusLine.classList.toggle("hidden", !t && !statusExtra); statusLine.classList.toggle("ed-status-err", tone === "error"); },
    /** Switches between viewing and editing without losing the text or the undo history. */
    setReadOnly(ro) { view.dispatch({ effects: lock.reconfigure(lockExt(ro)) }); host.classList.toggle("ro", ro); drawHistory(); },
    /** Selects the first place a path like lines[].sku points to and scrolls it into view. False when the JSON has no such path. */
    revealPath(path) {
      const at = locate(view.state, path); if (!at) return false;
      const line = view.state.doc.lineAt(at);
      view.dispatch({ selection: { anchor: at, head: Math.min(line.to, at + 80) }, effects: CM().EditorView.scrollIntoView(at, { y: "center" }) });
      return true;
    },
    // ---- hooks for things drawn over the text (the watch eye and suggestions live in watch-editor.js, not here) ----
    /** Every scalar in the JSON with its exact JSONPath: [{ path, key, from, to, kind, value, line }]. Empty when the text does not parse far enough. */
    leaves() { return leaves(view.state); },
    /** Replaces one range in a single undoable step and scrolls it into view. */
    replaceRange(from, to, text) { view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from, head: from + text.length }, effects: CM().EditorView.scrollIntoView(from, { y: "center" }), userEvent: "input.replace" }); },
    /** Where a document position is, relative to the editor box: { left, right, top, bottom } or null when that line is not drawn. */
    coordsAt(pos) { const c = view.coordsAtPos(pos); if (!c) return null; const h = host.getBoundingClientRect(); return { left: c.left - h.left, right: c.right - h.left, top: c.top - h.top, bottom: c.bottom - h.top }; },
    posAtPoint(x, y) { return view.posAtCoords({ x, y }); },
    lineEnd(pos) { return view.state.doc.lineAt(pos).to; },
    /** Runs `fn` when this editor is destroyed, so whatever hooked into it can let go. */
    onCleanup(fn) { cleanups.push(fn); },
    lineNumberAt(pos) { return view.state.doc.lineAt(pos).number; },
    caretLine() { return view.state.doc.lineAt(view.state.selection.main.head).number; },
    hasFocus() { return view.hasFocus; },
    /** Calls `fn` when text, caret, scroll or size change. Returns an unsubscribe function. */
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    /** A layer over the text for the caller's own elements. It ignores the pointer except on the elements placed in it. */
    overlay: null,
    /** Washes one line (0-based) and scrolls it to the middle. It stays until the editor goes. */
    markLine(n) {
      if (n < 0 || n >= view.state.doc.lines) return;
      const from = view.state.doc.line(n + 1).from;
      const r = el("div", { class: "ed-mark" });
      const place = () => { const c = api.coordsAt(from); r.hidden = !c; if (c) Object.assign(r.style, { top: `${c.top}px`, height: `${c.bottom - c.top}px` }); };
      api.overlay.append(r); api.subscribe(place);
      view.dispatch({ effects: CM().EditorView.scrollIntoView(from, { y: "center" }) });
      requestAnimationFrame(() => requestAnimationFrame(place));
    },
    /** Draws a 1px accent ring around the line holding `pos` for 1.5 seconds. */
    flash(pos) {
      const c = api.coordsAt(pos); if (!c) return;
      const r = el("div", { class: "ed-flash", style: `top:${c.top - 1}px;height:${c.bottom - c.top + 2}px` });
      api.overlay.append(r); setTimeout(() => r.remove(), 1500);
    },
    destroy() { live.delete(entry); clearTimeout(cursorTimer); subs.clear(); for (const f of cleanups.splice(0)) { try { f(); } catch { /* ignore */ } } try { onDestroy?.(); } catch { /* the owner is gone too */ } view.destroy(); host.remove(); },
  };

  // ---- tools cluster ----
  const tool = (ic, label, title, run, extra = {}) => el("button", { type: "button", class: "ed-btn" + (extra.editOnly ? " edit-only" : ""), title, "aria-label": title, "aria-haspopup": extra.popup ? "menu" : null, "aria-expanded": extra.popup ? "false" : null, onclick: (ev) => { run(api, ev.currentTarget); if (!extra.keepFocus) view.focus(); } }, icon(ic), el("span", { class: "ed-lbl" }, label));
  const undoBtn = tool("undo", "Undo", `Undo (${MOD}Z)`, () => CM().undo(view), { editOnly: true });
  const redoBtn = tool("redo", "Redo", `Redo (${MOD}Shift+Z)`, () => CM().redo(view), { editOnly: true });
  function drawHistory() { undoBtn.disabled = CM().undoDepth(view.state) === 0; redoBtn.disabled = CM().redoDepth(view.state) === 0; }
  // Left out where the owner already has its own formatting switch (the response's auto format).
  const fmtBtn = formatButton ? tool("format", "Format", "Pretty-print the JSON", (e) => { if (!e.format()) e.setStatus(formatCut ? "This does not look like JSON, nothing was changed." : "Not valid JSON yet, nothing was changed."); }, { editOnly: !formatCut }) : null;
  const expand = el("button", { type: "button", class: "ed-btn ed-expand", "aria-label": "Show or hide button names", title: "Show or hide button names", onclick: () => setLabels(document.documentElement.dataset.editorLabels !== "1") }, icon("chevron"));
  // Four sections, set apart by a line: the look of the text, what fills or saves the payload, history, search. An empty one is left out.
  const section = (label, buttons) => (buttons.length ? el("div", { class: "ed-grp" + (buttons.every((b) => b.classList.contains("edit-only")) ? " all-edit" : ""), role: "group", "aria-label": label }, ...buttons) : "");
  const cluster = el("div", { class: "ed-tools", role: "toolbar", "aria-label": "Editor tools" },
    expand,
    section("Format", fmtBtn ? [fmtBtn] : []),
    section("Payload", actions.map((a) => tool(a.icon, a.label, a.title ?? a.label, a.run, { editOnly: a.editOnly, keepFocus: a.keepFocus, popup: a.popup }))),
    section("Undo and redo", [undoBtn, redoBtn]),
    section("Search", [tool("search", "Find", `Find (${MOD}F)`, () => api.search(), { keepFocus: true })]));
  // Bottom edge: a muted line on the left and, when the caller has one, a small cluster on the right (run result, links).
  // Bottom right, just above the status line: Copy, and Download when the response is a file. Shown with the tools.
  const copyBtn = el("button", { type: "button", class: "ed-btn", title: "Copy all the text", "aria-label": "Copy all the text", onclick: async () => {
    try { await navigator.clipboard.writeText(api.value); toast("Copied", "ok"); } catch { view.focus(); CM().selectAll?.(view); toast("Copy was blocked here; the text is selected, press " + MOD + "C", "fail"); }
  } }, icon("copy"), el("span", { class: "ed-lbl" }, "Copy"));
  const dlBtn = download ? el("button", { type: "button", class: "ed-btn", title: download.title ?? "Download the file", "aria-label": download.title ?? "Download the file", onclick: () => download.run() }, icon("download"), el("span", { class: "ed-lbl" }, download.label ?? "Download")) : null;
  host.append(el("div", { class: "ed-tools ed-float", role: "toolbar", "aria-label": "Copy and download" }, dlBtn, copyBtn));
  const statusText = el("span", { class: "ed-status-text ell" });
  const statusLine = el("div", { class: "ed-status hint hidden", role: "status" }, statusText, statusExtra ? el("span", { class: "ed-status-extra" }, statusExtra) : null);
  host.append(cluster, statusLine);
  api.overlay = el("div", { class: "ed-overlay" });
  host.append(api.overlay);
  view.scrollDOM.addEventListener("scroll", () => { for (const f of subs) f(); }, { passive: true });
  new ResizeObserver(() => { for (const f of subs) f(); }).observe(host);
  api.setStatus(status);
  drawHistory();
  entry = { api, host, seen: false };
  live.add(entry);
  setTimeout(sweepEditors, 100);   // by then it is attached, so it counts as seen and a later detach is noticed
  return api;
}

/**
 * Editors are created while a section is being built and replaced wholesale when it redraws, so nothing calls destroy() on the old ones.
 * A CodeMirror view keeps a document-level selectionchange listener until it is destroyed, so they pile up over a long session.
 * sweepEditors() destroys the ones that were on the page and no longer are. One that has never been attached yet is left alone,
 * because a section is built before it is inserted.
 */
const live = new Set();
export function sweepEditors() {
  for (const x of live) {
    if (x.host.isConnected) x.seen = true;
    else if (x.seen) { live.delete(x); try { x.api.destroy(); } catch { /* already gone */ } }
  }
}

const keyOf = (state, prop) => { const n = prop.firstChild; if (!n || n.name !== "PropertyName") return null; try { return JSON.parse(state.doc.sliceString(n.from, n.to)); } catch { return null; } };

/** Path of the value under `pos`, written like the schema tables write it: customer.id, lines[], lines[].sku. */
export function pathAt(state, pos) {
  const segs = [];
  for (let cur = CM().syntaxTree(state).resolveInner(pos, 1); cur?.parent; cur = cur.parent) {
    const p = cur.parent;
    if (p.name === "Property") { const k = keyOf(state, p); if (k !== null) segs.push(k); }
    else if (p.name === "Array") segs.push("[]");
  }
  let out = "";
  for (const s of segs.reverse()) out += s === "[]" ? "[]" : (out ? "." : "") + s;
  return out;
}

/** Document position of a path, or null. Arrays resolve to their first item. */
function locate(state, path) {
  const segs = [];
  for (const part of path.split(".")) { const m = /^(.*?)((?:\[\])*)$/.exec(part); if (m[1]) segs.push(m[1]); for (let i = 0; i < m[2].length / 2; i++) segs.push("[]"); }
  let node = CM().syntaxTree(state).topNode.firstChild, at = node?.from ?? null;
  const punct = /^[\[\]{}:,]$/;
  const valueAfter = (n) => { for (let c = n; c; c = c.nextSibling) if (!c.type.isError && !punct.test(c.name) && c.name !== "PropertyName") return c; return null; };
  const named = (n) => valueAfter(n.firstChild);
  for (const seg of segs) {
    if (!node) return null;
    if (seg === "[]") { if (node.name !== "Array") return null; node = named(node); at = node?.from ?? at; }
    else {
      if (node.name !== "Object") return null;
      let found = null;
      for (let c = node.firstChild; c; c = c.nextSibling) if (c.name === "Property" && keyOf(state, c) === seg) { found = c; break; }
      if (!found) return null;
      at = found.from; node = valueAfter(found.firstChild?.nextSibling ?? null);
    }
  }
  return at;
}

/** The find box replaces the tools while open; its chevron grows a replace row. Esc or × brings the tools back. */
function findPanel(view, host) {
  const { SearchQuery, setSearchQuery, getSearchQuery, findNext, findPrevious, replaceNext, replaceAll, closeSearchPanel } = CM();
  const q0 = getSearchQuery(view.state);
  let caseSensitive = q0.caseSensitive, replacing = false;
  const editable = () => !view.state.readOnly;
  const input = el("input", { class: "find-in", placeholder: "Find", "aria-label": "Find in editor", "main-field": "true", autocomplete: "off", spellcheck: "false", value: q0.search });
  const repl = el("input", { class: "find-in", placeholder: "Replace with", "aria-label": "Replace with", autocomplete: "off", spellcheck: "false", value: q0.replace ?? "" });
  const count = el("span", { class: "find-count mono" });
  const query = () => new SearchQuery({ search: input.value, caseSensitive, replace: repl.value });
  const commit = () => { view.dispatch({ effects: setSearchQuery.of(query()) }); draw(); };
  const caseBtn = el("button", { type: "button", class: "icon find-case", title: "Match case", "aria-label": "Match case", "aria-pressed": String(caseSensitive), onclick: () => { caseSensitive = !caseSensitive; caseBtn.setAttribute("aria-pressed", String(caseSensitive)); commit(); input.focus(); } }, "Aa");
  const chev = el("button", { type: "button", class: "icon find-chev", title: "Show replace", "aria-label": "Show replace", "aria-expanded": "false", onclick: () => { replacing = !replacing; chev.setAttribute("aria-expanded", String(replacing)); chev.title = replacing ? "Hide replace" : "Show replace"; row2.classList.toggle("hidden", !replacing); if (replacing) repl.focus(); } }, icon("chevron"));
  const draw = () => {
    chev.classList.toggle("hidden", !editable());
    if (!editable()) row2.classList.add("hidden"); else row2.classList.toggle("hidden", !replacing);
    const q = getSearchQuery(view.state);
    if (!q.valid) { count.textContent = ""; return; }
    let n = 0; const c = q.getCursor(view.state);
    for (let r = c.next(); !r.done && n < 1000; r = c.next()) n++;
    count.textContent = n >= 1000 ? "1000+" : n === 0 ? "none" : String(n);
  };
  input.addEventListener("input", commit); repl.addEventListener("input", commit);
  const row2 = el("div", { class: "find-row hidden" }, el("span", { class: "find-chev-gap" }), repl,
    el("button", { type: "button", class: "find-act", title: "Replace this match", onclick: () => { commit(); replaceNext(view); repl.focus(); } }, "Replace"),
    el("button", { type: "button", class: "find-act", title: "Replace every match", onclick: () => { commit(); replaceAll(view); } }, "All"));
  const dom = el("div", { class: "find", onkeydown: (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeSearchPanel(view); view.focus(); }
    else if (e.key === "Enter" && (e.target === input || e.target === repl)) { e.preventDefault(); if (e.target === repl) { commit(); replaceNext(view); } else (e.shiftKey ? findPrevious : findNext)(view); }
  } },
  el("div", { class: "find-row" }, chev, input, count, caseBtn,
    el("button", { type: "button", class: "icon", title: "Previous match (Shift+Enter)", "aria-label": "Previous match", onclick: () => { findPrevious(view); input.focus(); } }, icon("up")),
    el("button", { type: "button", class: "icon", title: "Next match (Enter)", "aria-label": "Next match", onclick: () => { findNext(view); input.focus(); } }, icon("down")),
    el("button", { type: "button", class: "icon", title: "Close (Esc)", "aria-label": "Close find", onclick: () => { closeSearchPanel(view); view.focus(); } }, icon("x"))),
  row2);
  return { dom, top: true, mount() { host.classList.add("finding"); input.focus(); input.select(); draw(); }, update() { draw(); }, destroy() { host.classList.remove("finding"); } };
}
