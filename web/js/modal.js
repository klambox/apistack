import { el } from "./dom.js";

const TYPED = new Set(["text", "password", "number", "email", "url", "search", "tel"]);

/**
 * Enter in a one-line field takes the dialog's default button: the filled one in the footer, or the safe one of a confirmation. Not while an input method is composing
 * (Vietnamese, Japanese...: that Enter only commits the word), not on key repeat, and not when the field already used the key.
 * Textareas, editors, checkboxes and buttons keep what Enter means to them.
 */
export function enterTakes(e) {
  if (e.key !== "Enter" || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  const t = e.target;
  return t instanceof HTMLInputElement && TYPED.has(t.type) && t.dataset.enter !== "own";
}

/** A checkbox with its label and the reason beside it. */
export function checkRow(label, hint, checked = false) {
  const c = el("input", { type: "checkbox" });
  c.checked = checked;
  return { c, node: el("label", { class: "row", style: "align-items:flex-start;flex-wrap:nowrap;gap:8px" }, c, el("span", { style: "min-width:0" }, label, hint ? el("span", { class: "hint", style: "display:block" }, hint) : null)) };
}

/** Fixed-size dialog: width never depends on content. Esc closes, Enter in a field takes the default button, overlay press closes. */
export function openModal({ title, body, actions, height, width, onClose }) {
  const prev = document.activeElement;
  const close = () => { if (!overlay.isConnected) return; onClose?.(); overlay.remove(); removeEventListener("keydown", onKey, true); prev?.focus?.(); };
  // Only the top-most dialog reacts, so Esc on a confirm does not also close the dialog behind it.
  const onKey = (e) => { if (e.key === "Escape" && overlay === [...document.querySelectorAll(".overlay")].pop()) { e.stopPropagation(); close(); } };
  const mb = el("div", { class: "mb scroll" }, body);
  if (height) mb.style.setProperty("--mb-h", height + "px");
  const overlay = el("div", { class: "overlay", onmousedown: (e) => { if (e.target === overlay) close(); } },
    el("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": title },
      el("div", { class: "mh" }, title), mb,
      el("div", { class: "mf" }, ...actions({ close }))));
  if (width) overlay.firstChild.style.width = width + "px";
  // On the overlay, not on window: a field's own handler runs first and can claim the key.
  let taken = 0;
  overlay.addEventListener("keydown", (e) => {
    if (!enterTakes(e)) return;
    const b = overlay.querySelector(".mf button.primary, .mf button.safe");
    if (!b || b.disabled) return;   // disabled while a login is on its way, so it is not sent twice
    e.preventDefault();
    if (e.timeStamp - taken < 800) return;   // a quick second Enter must not create the same thing twice
    taken = e.timeStamp;
    b.click();
  });
  document.body.append(overlay);
  addEventListener("keydown", onKey, true);
  overlay.querySelector("input, textarea, .dd, button.primary, button.safe")?.focus();
  return { close };
}

/**
 * The one confirmation for removing anything. The safe answer is the quiet button and has the focus, so Enter and Esc both keep;
 * the action is the one filled red button. `text` (or a `body` node) says what goes and what is not touched. `onKeep` runs when nothing
 * was removed, however the dialog was left.
 */
export function confirmRemove({ title, text, body, action, keep = "Keep them", run, onKeep, width = 420 }) {
  let removing = false;
  const content = body ?? Object.assign(document.createElement("p"), { textContent: text });
  return openModal({ title, width, body: content, onClose: () => { if (!removing) onKeep?.(); }, actions: ({ close }) => [
    Object.assign(document.createElement("button"), { type: "button", className: "safe", textContent: keep, onclick: close }),
    Object.assign(document.createElement("button"), { type: "button", className: "danger", textContent: action, onclick: () => { removing = true; close(); run(); } }),
  ] });
}
