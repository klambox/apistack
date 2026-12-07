import { el, accentFold } from "./dom.js";

/**
 * Replaces the look of a <select> with our own list. The real select stays in the DOM, hidden, and remains the
 * source of truth for .value; choosing an item sets it and fires input + change like a native one would.
 */
export function enhanceSelect(select) {
  select.style.display = "none";
  const label = el("span", { class: "ell" });
  const btn = el("button", { class: "dd", type: "button", role: "combobox", "aria-haspopup": "listbox", "aria-expanded": "false" }, label, el("span", { class: "muted", "aria-hidden": "true" }, "▾"));
  const sync = () => { label.textContent = select.selectedOptions[0]?.textContent ?? ""; };
  select.after(btn);
  sync();
  select.syncDropdown = sync; // call after setting select.value from code

  let list = null, active = 0, items = [];
  const close = () => {
    if (!list) return;
    list.remove(); list = null; btn.setAttribute("aria-expanded", "false");
    for (const [t, f, o] of hs) removeEventListener(t, f, o);
  };
  const choose = (i) => {
    select.selectedIndex = i; sync(); close(); btn.focus();
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const hs = [
    ["mousedown", (e) => { if (list && !list.contains(e.target) && !btn.contains(e.target)) close(); }, true],
    ["scroll", (e) => { if (list && !list.contains(e.target)) close(); }, true],
    ["resize", close, false],
  ];
  const open = () => {
    if (list) return;
    const opts = [...select.options];
    const many = opts.length > 8;
    list = el("div", { class: "dd-list", role: "listbox" });
    const filter = many ? el("input", { class: "dd-filter", placeholder: "Filter", "aria-label": "Filter options" }) : null;
    const box = el("div");
    list.append(...(filter ? [filter] : []), box);
    const render = () => {
      const q = accentFold(filter?.value ?? "");
      items = opts.map((o, i) => ({ o, i })).filter(({ o }) => accentFold(o.textContent).includes(q));
      active = Math.max(0, items.findIndex(({ i }) => i === select.selectedIndex));
      box.replaceChildren(...items.map(({ o, i }, k) => el("div", { class: "dd-opt" + (k === active ? " active" : ""), role: "option", "aria-selected": String(i === select.selectedIndex), onmousedown: (e) => { e.preventDefault(); choose(i); } }, o.textContent)));
    };
    render();
    document.body.append(list);
    const r = btn.getBoundingClientRect();
    list.style.minWidth = r.width + "px";
    const h = list.offsetHeight;
    const below = innerHeight - r.bottom - 8, above = r.top - 8;
    list.style.left = Math.max(8, Math.min(innerWidth - list.offsetWidth - 8, r.left)) + "px";
    if (h > below && above > below) { list.style.bottom = innerHeight - r.top + 4 + "px"; list.style.maxHeight = Math.min(260, above) + "px"; }
    else { list.style.top = r.bottom + 4 + "px"; list.style.maxHeight = Math.min(260, below) + "px"; }
    btn.setAttribute("aria-expanded", "true");
    for (const [t, f, o] of hs) addEventListener(t, f, o);
    const move = (d) => { active = Math.max(0, Math.min(items.length - 1, active + d)); [...box.children].forEach((c, k) => c.classList.toggle("active", k === active)); box.children[active]?.scrollIntoView({ block: "nearest" }); };
    const onKey = (e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
      else if (e.key === "Enter") { e.preventDefault(); if (items[active]) choose(items[active].i); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); btn.focus(); }
      else if (e.key === "Tab") close();
    };
    list.addEventListener("keydown", onKey);
    btn._onKey = onKey;
    if (filter) { filter.addEventListener("input", render); filter.focus(); } else btn.focus();
  };
  btn.addEventListener("click", () => (list ? close() : open()));
  btn.addEventListener("keydown", (e) => {
    if (list) { btn._onKey?.(e); return; }
    if (["Enter", " ", "ArrowDown"].includes(e.key)) { e.preventDefault(); open(); }
  });
  return btn;
}

/** Builds a select with options and enhances it in one go. Returns the hidden select; its .parentNode holds both. */
export function selectField(options, value, onchange) {
  const s = el("select", {}, options.map((o) => el("option", { value: o.value ?? o }, o.label ?? o)));
  s.value = value ?? options[0]?.value ?? options[0];
  const wrap = el("div", { class: "grow" }, s);
  enhanceSelect(s);
  if (onchange) s.addEventListener("change", () => onchange(s.value));
  return { select: s, node: wrap };
}
