import { icon, el } from "./dom.js";

let current = null;
export const menuOpen = () => !!current;

/**
 * A small action menu under a button, following the custom-control rules: drawn by us (never an OS menu), fixed-position so no scroll pane
 * clips it, flipped above the button when there is no room below, role=menu with arrow keys, Enter/Space to take, Esc to close and give
 * the focus back. Any press or scroll outside, and a resize, close it. items: [{ label, run, danger, disabled, title }] or "-" for a separator.
 */
export function openMenu(anchor, items, { onClose } = {}) {
  closeMenu();
  const box = el("div", { class: "pm", role: "menu", "aria-label": anchor.getAttribute("aria-label") ?? "Actions" });
  const btns = [];
  for (const it of items) {
    if (it === "-") { box.append(el("div", { class: "pm-sep", role: "separator" })); continue; }
    const b = el("button", { type: "button", role: it.checked === undefined ? "menuitem" : "menuitemradio", "aria-checked": it.checked === undefined ? null : String(it.checked), class: "pm-item" + (it.danger ? " danger" : ""), disabled: it.disabled ? true : null, title: it.title ?? null, onclick: () => { const run = it.run; close(true); run?.(); } }, it.icon ? icon(it.icon) : null, it.label);
    if (!it.disabled) btns.push(b);   // the arrows pass over what cannot be taken
    box.append(b);
  }
  document.body.append(box);
  const r = anchor.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
  const below = innerHeight - r.bottom >= h + 8;
  box.style.top = (below ? r.bottom + 4 : Math.max(8, r.top - h - 4)) + "px";
  box.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + "px";
  anchor.setAttribute("aria-expanded", "true");
  const move = (d) => { const i = btns.indexOf(document.activeElement); btns[(i + d + btns.length) % btns.length]?.focus(); };
  const hs = [
    ["mousedown", (e) => { if (!box.contains(e.target) && !anchor.contains(e.target)) close(false); }, true],
    ["keydown", (e) => {
      if (!box.isConnected) return;
      if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    }, true],
    ["resize", () => close(false), false],
    ["scroll", (e) => { if (!box.contains(e.target)) close(false); }, true],
  ];
  for (const [t, f, o] of hs) addEventListener(t, f, o);
  function close(refocus) {
    if (!box.isConnected) return;
    box.remove(); for (const [t, f, o] of hs) removeEventListener(t, f, o);
    anchor.setAttribute("aria-expanded", "false");
    if (current === api) current = null;
    if (refocus) anchor.focus();
    onClose?.();
  }
  const api = { close, box };
  current = api;
  btns[0]?.focus();
  return api;
}
export function closeMenu() { current?.close(false); }
