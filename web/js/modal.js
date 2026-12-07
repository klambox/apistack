import { el } from "./dom.js";

/** Fixed-size dialog: width never depends on content. Esc closes, overlay press closes. */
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
  document.body.append(overlay);
  addEventListener("keydown", onKey, true);
  overlay.querySelector("input, textarea, .dd, button.primary")?.focus();
  return { close };
}

/**
 * The one confirmation for removing anything. The safe answer is the filled button and has the focus, so Enter and Esc both keep;
 * the action is the red-bordered one. `text` (or a `body` node) says what goes and what is not touched. `onKeep` runs when nothing
 * was removed, however the dialog was left.
 */
export function confirmRemove({ title, text, body, action, keep = "Keep them", run, onKeep, width = 420 }) {
  let removing = false;
  const content = body ?? Object.assign(document.createElement("p"), { textContent: text });
  return openModal({ title, width, body: content, onClose: () => { if (!removing) onKeep?.(); }, actions: ({ close }) => [
    Object.assign(document.createElement("button"), { type: "button", className: "primary", textContent: keep, onclick: close }),
    Object.assign(document.createElement("button"), { type: "button", className: "danger", textContent: action, onclick: () => { removing = true; close(); run(); } }),
  ] });
}
