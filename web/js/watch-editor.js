import { el, icon } from "./dom.js";
import * as W from "./watch.js";
import * as V from "./variables.js";import { envById } from "./state.js";

/**
 * The watch tools drawn over a JSON editor: on a run result an eye after a value (add it to Watching, or stop), and on an empty slot a suggestion from a watch
 * that fits ("1042 from orders.create · 2 min ago [Tab] [Use]"). They sit in the editor's overlay layer, so the text and the undo history are
 * never touched except by an explicit Use. The eye shows on the line under the pointer or the caret, so it needs no hover on a touch screen.
 * root: "request" (the payload, whose paths already start at path_params, query or body) or "response" (a run result, whose document is the body).
 */
export function attachWatchTools(editor, { root, collection, endpoint, env, suggest = false }) {
  const layer = editor.overlay;
  let hover = null;
  let tapped = null;      // the line last pressed or tapped: touch has no hover, and a read-only viewer has no caret, so this keeps the eye reachable
  const dismissed = new Set();
  const addr = (leaf) => ({ collection, endpoint, env, root, path: root === "response" ? "$.body" + leaf.path.slice(1) : leaf.path });
  const REQ = /^\$\.(path_params|query|body)(?=$|[.\[])/;
  const SECRET = /pass(word|wd)?|token|secret|authorization|api[-_]?key|cookie|credential|session/i;
  let shown = [];   // { leaf, sug } currently drawn

  const draw = () => {
    layer.querySelectorAll(".ed-wx").forEach((n) => n.remove());
    shown = [];
    const all = editor.leaves().filter((l) => (root === "response" ? l.path !== "$" : REQ.test(l.path)));
    if (!all.length) return;
    const caret = editor.hasFocus() ? editor.caretLine() : null;
    const done = new Set();
    const slotList = suggest ? W.slots() : [];   // read once per draw: it walks the syntax tree
    for (const l of all) {
      const slot = suggest && !dismissed.has(l.path) ? slotList.find((x) => x.path === l.path) : null;
      // A variable of the same name comes first: the person defined it on purpose. A dynamic one is never "already there", it makes a new value each time.
      const vr = slot ? V.suggestionFor(slot, env) : null;
      let sug = vr ?? (slot ? W.suggestionFor(slot) : null);
      if (sug && !V.isDynamic(sug.kind) && sug.kind !== undefined && W.fmtValue(sug.value) === W.fmtValue(l.value)) sug = null;
      else if (sug && !vr && W.fmtValue(sug.value) === W.fmtValue(l.value)) sug = null;   // already that value: nothing to suggest
      const active = l.line === hover || l.line === caret || l.line === tapped;
      if (!sug && !active) continue;
      if (done.has(l.line)) continue;
      const c = editor.coordsAt(editor.lineEnd(l.to));
      if (!c) continue;
      done.add(l.line);
      const kids = [];
      if (sug) {
        const isVar = !!vr;
        const other = !isVar && sug.env !== env;
        const from = isVar ? `variable ${sug.name}` : `from ${sug.endpoint} · ${other ? (envById(sug.env)?.name ?? sug.env) + " · " : ""}${W.ageOf(sug.at)}`;
        kids.push(el("span", { class: "ed-sug", title: `Suggestion from ${isVar ? "Variables: " + sug.name : "Watching: " + W.label(sug)}. ${l.value === null || l.value === "" ? "Tab or Use fills it in" : "Use replaces the current value"}; Esc dismisses it.` },
          el("span", { class: "ed-sug-val mono" }, isVar ? V.describe(sug) : W.fmtValue(sug.value)), el("span", { class: "ed-sug-from" }, from),
          l.value === null || l.value === "" ? el("kbd", {}, "Tab") : null,
          el("button", { type: "button", class: "ed-sug-use", onmousedown: (e) => e.preventDefault(), onclick: () => (isVar ? V.use(sug) : W.use(sug)) }, "Use")));
        shown.push({ leaf: l, sug, isVar, empty: l.value === null || l.value === "" });
      }
      if (active && !(root === "request" && SECRET.test(l.path))) {   // the server refuses these: no button that only ends in an error
        const a = addr(l), have = W.find(a);
        const on = !!have;
        kids.push(el("button", { type: "button", class: "ed-eye", "aria-pressed": String(on), title: on ? `Stop watching ${l.path.replace(/^\$\./, "")}` : `Watch ${l.path.replace(/^\$\./, "")}`, "aria-label": on ? "Stop watching this value" : "Watch this value",
          onmousedown: (e) => e.preventDefault(), onclick: () => W.toggle(a) }, icon("eye")));
      }
      layer.append(el("div", { class: "ed-wx", style: `left:${Math.round(c.right) + 8}px;top:${Math.round(c.top)}px;height:${Math.round(c.bottom - c.top)}px` }, ...kids));
    }
  };
  let raf = 0;
  const soon = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(draw); };
  const offEditor = editor.subscribe(soon);
  const offWatch = W.onWatches(soon), offVars = V.onVariables(soon);
  const offTarget = W.onTarget(soon);
  const move = (e) => { const pos = editor.posAtPoint(e.clientX, e.clientY); const ln = pos == null ? null : editor.lineNumberAt(pos); if (ln !== hover) { hover = ln; soon(); } };
  const press = (e) => { const pos = editor.posAtPoint(e.clientX, e.clientY); const ln = pos == null ? null : editor.lineNumberAt(pos); if (ln !== null && !e.target.closest?.(".ed-wx")) { tapped = ln; soon(); } };
  editor.host.addEventListener("pointerdown", press);
  const leave = () => { if (hover !== null) { hover = null; soon(); } };
  editor.host.addEventListener("mousemove", move);
  editor.host.addEventListener("mouseleave", leave);
  // Tab fills the suggestion on the caret line, Esc dismisses it. With none showing, both keep doing what they always did (leave the editor, close find).
  editor.host.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" && e.key !== "Escape") return;
    if (e.shiftKey && e.key === "Tab") return;
    const caret = editor.caretLine();
    const s = shown.find((x) => x.leaf.line === caret);
    if (!s || !editor.hasFocus()) return;
    // Tab fills only an empty slot; on a value that is already there it keeps moving focus, so Tab never gets in the way. Use does it with a click.
    if (e.key === "Tab" && !s.empty) return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === "Tab") (s.isVar ? V.use(s.sug) : W.use(s.sug)); else { dismissed.add(s.leaf.path); soon(); }
  }, true);
  editor.onCleanup(() => { offEditor(); offWatch(); offVars(); offTarget(); cancelAnimationFrame(raf); editor.host.removeEventListener("mousemove", move); editor.host.removeEventListener("mouseleave", leave); editor.host.removeEventListener("pointerdown", press); });
  soon();
}
