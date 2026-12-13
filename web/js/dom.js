// Every value shown comes from files or API responses, so DOM is built with textContent only and never parsed as HTML.
export function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "value") n.value = v;
    else if (v === true) n.setAttribute(k, "");
    else n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k);
  return n;
}

// 16x16, stroke 1.3, currentColor, no fill, round caps (UI design rules).
const ICONS = {
  inbox: "M2 9.5 3.8 3h8.4L14 9.5V13H2zM2 9.5h3.6l.9 1.6h3l.9-1.6H14",
  shield: "M8 1.8 13 3.6v4c0 3-2 5.2-5 6.6-3-1.4-5-3.6-5-6.6v-4z M5.6 8l1.7 1.7L10.6 6.3",
  sun: "M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6zM8 1v1.6M8 13.4V15M1 8h1.6M13.4 8H15M3 3l1.1 1.1M11.9 11.9 13 13M13 3l-1.1 1.1M4.1 11.9 3 13",
  moon: "M13.5 9.6A5.7 5.7 0 0 1 6.4 2.5a5.7 5.7 0 1 0 7.1 7.1z",
  settings: "M2 4h7M12 4h2M2 8h2M7 8h7M2 12h9M14 12h0M10 2.5v3M5.5 6.5v3M12 10.5v3",
  chevron: "M6 3.5 10.5 8 6 12.5",
  plus: "M8 3v10M3 8h10",
  pin: "M9.8 2.2 13.8 6.2 11.6 7.1 9.6 9.1 9.9 12 8.9 13 6.6 10.7 3 14.3 2.5 13.8 6.1 10.2 3.8 7.9 4.8 6.9 7.7 7.2 9.7 5.2z",
  folderplus: "M2 4.5h4l1.2 1.5H14v6.5H2zM8 8v3M6.5 9.5h3",
  up: "M8 12.5v-9M4 7l4-4 4 4",
  down: "M8 3.5v9M4 9l4 4 4-4",
  grip: "M6 3.5h.01M10 3.5h.01M6 8h.01M10 8h.01M6 12.5h.01M10 12.5h.01",
  x: "M4 4l8 8M12 4l-8 8",
  edit: "M7 3H3v10h10V9M12 2.5l1.5 1.5-5 5-2 .5.5-2z",
  toDocs: "M4 2.5h5l3 3v8H4zM9 2.5v3h3M6 10h4M8.5 8.5L10 10l-1.5 1.5",
  clone: "M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3M9.5 7.5v4M7.5 9.5h4",
  person: "M8 7.5a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4zM3 14c.5-3 2.5-4.5 5-4.5s4.5 1.5 5 4.5",
  clock: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 4.8V8l2.3 1.5",
  seal: "M8 1.5l1.6 1.4 2.1-.2.6 2 1.8 1.2-.8 2 .8 2-1.8 1.2-.6 2-2.1-.2L8 14.5l-1.6-1.4-2.1.2-.6-2-1.8-1.2.8-2-.8-2 1.8-1.2.6-2 2.1.2zM5.5 8l1.8 1.8 3.5-3.3",
  byType: "M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3",
  viewCompact: "M2.5 3h4.5v4H2.5zM9 3h4.5v4H9zM2.5 9h4.5v4H2.5zM9 9h4.5v4H9z",
  viewList: "M2.5 2.5h11v4h-11zM2.5 9.5h11v4h-11z",
  byDate: "M2.5 3.5h11v10h-11zM2.5 6.5h11M5.5 2v3M10.5 2v3M5 9h.01M8 9h.01M11 9h.01M5 11.3h.01M8 11.3h.01",
  byStatus: "M1.5 8.5h3l2-5 3 9 2-4h3",
  byNone: "M8 2l6 3-6 3-6-3zM2 8.5l6 3 6-3M2.5 14 13.5 2",
  saveAs: "M8.5 3H3v10h10V7.5M12 1.8v4.8M9.6 4.2h4.8",
  hash: "M6.6 2.5 5.2 13.5M11 2.5 9.6 13.5M3 5.8h10.5M2.5 10.2H13",
  log: "M4 2.2a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6zM4 6.7a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6zM4 11.2a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6zM4 4.8v1.9M4 9.3v1.9M8 3.5h5.5M8 8h4M8 12.5h5.5",
  keepopen: "M2.5 2.5h11v11h-11zM2.5 8.5h11M5 5.5h6",
  search: "M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM14 14l-3.5-3.5",
  menu: "M2.5 4h11M2.5 8h11M2.5 12h11",
  key: "M10.5 5.5a3 3 0 1 1-1.1 2.3L3 14.2V12h2v-1.6h1.6L9.4 7.8a3 3 0 0 1 1.1-2.3z",
  play: "M4.5 3l8 5-8 5z",
  check: "M3 8.5 6.5 12 13 4.5",
  // Braces with a spark: the JSON, tidied for you. One icon for the Format tool and the response's auto format switch.
  format: "M5.5 2.5c-1.6 0-1.8.8-1.8 2v1.6c0 1-.5 1.6-1.5 1.9 1 .3 1.5.9 1.5 1.9v1.6c0 1.2.2 2 1.8 2M8.5 2.5h1c1.2 0 1.6.6 1.6 1.7v1.3c0 .6.3 1 .9 1.2M11 8.6c.4 2 .9 2.5 2.9 2.9-2 .4-2.5.9-2.9 2.9-.4-2-.9-2.5-2.9-2.9 2-.4 2.5-.9 2.9-2.9z",
  formatOff: "M5.5 2.5c-1.6 0-1.8.8-1.8 2v1.6c0 1-.5 1.6-1.5 1.9 1 .3 1.5.9 1.5 1.9v1.6c0 1.2.2 2 1.8 2M8.5 2.5h1c1.2 0 1.6.6 1.6 1.7v1.3c0 .6.3 1 .9 1.2M11 8.6c.4 2 .9 2.5 2.9 2.9-2 .4-2.5.9-2.9 2.9-.4-2-.9-2.5-2.9-2.9 2-.4 2.5-.9 2.9-2.9zM2 14 14 2",   // the same, struck through: the switch is off
  copy: "M5 2.5h8v8H5zM3 5.5v8h8",
  eye: "M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z",
  eyeoff: "M2 2l12 12M6.4 3.8A6.5 6.5 0 0 1 8 3.5C12 3.5 14.5 8 14.5 8a11 11 0 0 1-2.2 2.7M9.7 12.2c-.5.2-1 .3-1.7.3C4 12.5 1.5 8 1.5 8a11 11 0 0 1 2.5-3",
  form: "M2.5 3.5h11v3.5h-11zM2.5 9h11v3.5h-11z",
  raw: "M6 3c-1.5 0-1.5 1-1.5 2.5S4 8 3 8c1 0 1.5.5 1.5 2.5S4.5 13 6 13M10 3c1.5 0 1.5 1 1.5 2.5S12 8 13 8c-1 0-1.5.5-1.5 2.5S11.5 13 10 13",
  lock: "M4.5 7V5a3.5 3.5 0 0 1 7 0v2M3.5 7h9v6.5h-9zM8 9.5v2",
  logout: "M6.5 3H3.5v10h3M10 5.5 12.5 8 10 10.5M12.5 8H6.5",
  info: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 7.5v3.5M8 5.2h.01",
  undo: "M3.5 6.5h6a3.5 3.5 0 0 1 0 7H6M3.5 6.5l3-3M3.5 6.5l3 3",
  redo: "M12.5 6.5h-6a3.5 3.5 0 0 0 0 7H10M12.5 6.5l-3-3M12.5 6.5l-3 3",
  example: "M4 2.5h8v11L8 10.5l-4 3z",
  history: "M3 3.5h10M3 7h5M3 10.5h3M11 14a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM11 9.5V11l1 .7",
  clear: "M5 3H3.5v10H5M11 3h1.5v10H11M6.5 8h3",
  download: "M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10",
  trash: "M3 4.5h10M6.5 4.5v-2h3v2M4.5 4.5l.6 9h5.8l.6-9M7 7v4M9 7v4",
  dock: "M2.5 3h11v10h-11zM9.5 3v10",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  help: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM6.2 6.2a1.8 1.8 0 1 1 2.5 1.7c-.5.2-.7.6-.7 1.1v.4M8 11.5h.01",
};
export function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(ns, "svg");
  s.setAttribute("viewBox", "0 0 16 16"); s.setAttribute("class", "ic"); s.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(ns, "path"); p.setAttribute("d", ICONS[name]); s.append(p);
  return s;
}
/** The apistack mark: three pills, the top one in the accent colour. Drawn here so it follows the skin and theme. */
export function logo(px = 22) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("class", "mark"); s.setAttribute("viewBox", "0 0 32 32"); s.setAttribute("width", px); s.setAttribute("height", px); s.setAttribute("aria-hidden", "true");
  for (const [d, top] of [["M8 7h18a2 2 0 0 1 0 4H8a2 2 0 0 1 0-4z", true], ["M6 14h14a2 2 0 0 1 0 4H6a2 2 0 0 1 0-4z"], ["M10 21h16a2 2 0 0 1 0 4H10a2 2 0 0 1 0-4z"]]) {
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", d); if (top) p.setAttribute("class", "top"); s.append(p);
  }
  return s;
}
/** Small colour marker for an environment. The colour is the human's own label, chosen from a fixed palette. */
export const envDot = (e) => {
  const color = e?.color || "grey", name = e?.name || "Environment";
  const tip = `${name}${e?.production ? " (production)" : ""}${e?.url ? ": " + e.url : ""}`;
  // Always shown beside the environment's name, so it needs no texture; the tooltip adds the URL.
  return el("span", { class: "env-dot", style: `--c:var(--env-${color})`, "data-tip": tip, role: "img", "aria-label": tip });
};
/** A status dot (ok, warn, fail or none) that says in words what it means: colour alone is not enough, and touch has no hover.
 * In Mono at Saturation 0 every status dot gets the same texture wherever it appears (see mono-textures in app.css). */
export const dot = (kind, tip) => el("span", { class: "dot " + (kind ?? ""), "data-tip": tip, role: "img", "aria-label": tip });
/** What an HTTP status means, in a few words, for tooltips. */
export const statusWord = (n) => (n < 200 ? "Informational" : n < 300 ? "Success" : n < 400 ? "Redirect" : n < 500 ? "Client error: the request was refused or wrong" : "Server error");
export const iconButton = (name, title, onclick, extra = {}) => el("button", { class: "icon", type: "button", title, "aria-label": title, onclick, ...extra }, icon(name));

/**
 * A tooltip for content that matters, drawn by us (the browser's title attribute is OS-drawn and unreadable on touch).
 * Shows on hover or keyboard focus; a tap toggles it. `build()` returns the nodes, or nothing to show nothing.
 */
export function tooltip(anchor, build) {
  let tip = null, timer = null;
  const hide = () => { clearTimeout(timer); tip?.remove(); tip = null; removeEventListener("scroll", hide, true); removeEventListener("pointerdown", away, true); gone.disconnect(); };
  const away = (e) => { if (!anchor.contains(e.target) && !tip?.contains(e.target)) hide(); };
  // A redraw (another environment, a reload) removes the anchor without any mouseleave or blur, and the tip would stay for ever.
  const gone = new MutationObserver(() => { if (!anchor.isConnected) hide(); });
  const show = () => {
    if (tip || !anchor.isConnected) return;
    const kids = build(); if (!kids || (Array.isArray(kids) && !kids.length)) return;
    tip = el("div", { class: "tip", role: "tooltip" }, kids);
    document.body.append(tip);
    const r = anchor.getBoundingClientRect();
    tip.style.left = Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, r.left)) + "px";
    tip.style.top = r.bottom + 6 + "px";
    addEventListener("scroll", hide, true);
    addEventListener("pointerdown", away, true);
    gone.observe(document.body, { childList: true, subtree: true });
  };
  anchor.tabIndex = 0;
  anchor.addEventListener("mouseenter", () => { if (matchMedia("(hover:hover)").matches) timer = setTimeout(show, 250); });
  anchor.addEventListener("mouseleave", hide);
  anchor.addEventListener("focus", show);
  anchor.addEventListener("blur", hide);
  anchor.addEventListener("click", () => (tip ? hide() : show()));
  anchor.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  return anchor;
}

/**
 * One tooltip for every element that carries data-tip, whatever theme is on: indicators (dots, status chips, badges) must say what they mean.
 * Hover (on hover devices) or keyboard focus shows it, a tap toggles it, Esc, scroll or a redraw of the page hides it. Drawn by us because the
 * browser's title attribute is OS-drawn, slow and unreadable on touch.
 */
export function enableTips() {
  let tip = null, owner = null, timer = null;
  const gone = new MutationObserver(() => { if (owner && !owner.isConnected) hide(); });   // removed by a redraw: no event says so
  const hide = () => { clearTimeout(timer); tip?.remove(); tip = null; owner = null; gone.disconnect(); };
  const show = (a) => {
    const text = a.dataset.tip; if (!text || !a.isConnected) return;
    hide(); owner = a; gone.observe(document.body, { childList: true, subtree: true });
    tip = el("div", { class: "tip tip-sm", role: "tooltip" }, text);
    document.body.append(tip);
    const r = a.getBoundingClientRect();
    tip.style.left = Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, r.left + r.width / 2 - tip.offsetWidth / 2)) + "px";
    tip.style.top = (r.bottom + tip.offsetHeight + 12 > innerHeight ? r.top - tip.offsetHeight - 6 : r.bottom + 6) + "px";
    timer = setTimeout(hide, 6000);   // a tap-opened tip must not stay forever
  };
  const near = (e) => e.target.closest?.("[data-tip]");
  document.addEventListener("mouseover", (e) => {
    if (owner && !owner.isConnected) hide();
    const a = near(e); if (!a || a === owner || !matchMedia("(hover:hover)").matches) return;
    clearTimeout(timer); timer = setTimeout(() => show(a), 250);
  });
  document.addEventListener("mouseout", (e) => { const a = near(e); if (a && !a.contains(e.relatedTarget)) hide(); });
  document.addEventListener("focusin", (e) => { const a = near(e); if (a && a.matches(":focus-visible")) show(a); });
  document.addEventListener("focusout", hide);
  document.addEventListener("click", (e) => { const a = near(e); if (!a) return hide(); if (owner === a) hide(); else show(a); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  addEventListener("scroll", hide, true);
}
enableTips();

export function toast(msg, kind = "") {
  const t = el("div", { class: "toast " + kind, role: "status" }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), kind === "fail" ? 5000 : 2500);
}

// UI state lives in localStorage; every access is guarded because storage can be blocked.
export const store = {
  get(k, d) { try { const v = localStorage.getItem("apistack." + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("apistack." + k, JSON.stringify(v)); } catch { /* storage blocked */ } },
};

export const TOKEN = document.querySelector('meta[name="apistack-token"]').content;
export async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-apistack-token": TOKEN, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

export const accentFold = (s) => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\u0111/g, "d");   // d with stroke does not decompose
export function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

/** A popover anchored under a button. Closes on outside press, Esc, scroll outside it and resize. */
export function popover(anchor, build, { width } = {}) {
  closePopovers();
  const box = el("div", { class: "pop", role: "dialog" });
  if (width) box.style.width = width + "px";
  build(box);
  document.body.append(box);
  const r = anchor.getBoundingClientRect();
  const w = box.offsetWidth;
  box.style.left = Math.max(10, Math.min(innerWidth - w - 10, r.right - w)) + "px";
  box.style.top = r.bottom + 6 + "px";
  const off = () => { box.remove(); for (const [t, f, o] of hs) removeEventListener(t, f, o); anchor.setAttribute("aria-expanded", "false"); };
  const hs = [
    // A confirmation opened from this list sits above it: its clicks and its Esc are not "outside" this list.
    ["mousedown", (e) => { if (!box.contains(e.target) && !anchor.contains(e.target) && !e.target.closest?.(".overlay")) off(); }, true],
    ["keydown", (e) => { if (e.key === "Escape" && !document.querySelector(".overlay")) { off(); anchor.focus(); } }, true],
    ["resize", off, false],
    ["scroll", (e) => { if (!box.contains(e.target)) off(); }, true],
  ];
  for (const [t, f, o] of hs) addEventListener(t, f, o);
  box._close = off;
  anchor.setAttribute("aria-expanded", "true");
  return box;
}
export function closePopovers() { document.querySelectorAll(".pop").forEach((p) => p._close?.()); }
