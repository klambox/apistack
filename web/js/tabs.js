import { el, store } from "./dom.js";

/**
 * The header's tabs, from one list. A tab that is not ready is left out, not greyed out: a reason that only a tooltip can give is never
 * seen on a touch screen. One tab is in the Tab order; arrows, Home and End move between them. When there are more than fit, the strip
 * scrolls sideways and keeps the selected one in view.
 */
export const TABS = [
  { id: "docs", label: "API Docs", ready: true },
  { id: "payloads", label: "Payloads", ready: true },
  { id: "flows", label: "Flows", ready: false },   // comes after the docs are solid
];

export function buildTabs(tabs = TABS, onSelect = () => {}) {
  const shown = tabs.filter((t) => t.ready);
  const saved = store.get("section", null);
  let current = shown.some((t) => t.id === saved) ? saved : shown[0]?.id;
  const buttons = shown.map((t) => el("button", { type: "button", role: "tab", "data-tab": t.id, onclick: () => select(t.id) }, t.label));
  const nav = el("nav", { class: "tabs", role: "tablist", "aria-label": "Sections" }, ...buttons);
  function mark() {
    for (const b of buttons) { const on = b.dataset.tab === current; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; }
  }
  function select(id) {
    const before = current, changed = id !== current;
    const show = (to) => { current = to; store.set("section", to); mark(); nav.querySelector(`[data-tab="${to}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }); };
    show(id);
    // Leaving a page with unsaved edits can be refused; the strip then goes back to where the page still is.
    return Promise.resolve(changed ? onSelect(id) : true).then((ok) => { if (ok === false) show(before); return ok !== false; });
  }
  nav.go = select;   // for code that sends the person to another tab: the strip has to follow, and may be refused
  nav.addEventListener("keydown", (e) => {
    const i = buttons.indexOf(document.activeElement), n = buttons.length;
    const to = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : null;
    if (i < 0 || to === null) return;
    e.preventDefault(); buttons[to].focus(); select(buttons[to].dataset.tab);
  });
  // A mouse wheel only turns up and down; give it the strip when the strip has somewhere to go.
  nav.addEventListener("wheel", (e) => {
    if (nav.scrollWidth <= nav.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault(); nav.scrollLeft += e.deltaY;
  }, { passive: false });
  mark();
  // A saved tab can start outside a narrow strip; bring it into view once the header is on the page.
  requestAnimationFrame(() => nav.querySelector(`[data-tab="${current}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
  return nav;
}
