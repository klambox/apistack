import { el, icon, store, iconButton, toast } from "./dom.js";
import { envById, onView, collectionOf, visibleEnvs } from "./state.js";
import { confirmRemove } from "./modal.js";
import { openMenu, menuOpen } from "./popmenu.js";
import * as W from "./watch.js";
import * as V from "./variables.js";
import { openVariableDialog } from "./variable-dialog.js";

/**
 * The Watch panel: a handle on the right edge that opens a floating panel (or docks it as a third column). Two sections, Watching (open by
 * default) and Variables (closed by default); opening one closes the other. Watching has Pinned above the rest and an environment filter;
 * Variables are the person's own named values, global or tied to an environment. Every item is two rows (a grey line and the buttons, then
 * name = value). Open, docked and the open section are remembered in this browser; the filters are not, they follow the environment in use.
 */
export function buildWatchPanel(body) {
  let open = store.get("watchOpen", false), docked = store.get("watchDocked", false);
  let section = store.get("watchSection", "watching");   // "watching", "variables" or null (both closed)
  let filter = null;           // watching: null follows the environment in use, else "all" or an environment id
  let vfilter = null;          // variables: null = global plus the environment in use; "all", "global" or an environment id
  let held = false;            // a menu is open: do not rebuild rows under it, redraw when it closes

  const count = el("span", { class: "wp-count" });
  const handle = el("button", { type: "button", class: "wp-handle", title: "Open the Watch panel", "aria-label": "Open the Watch panel", "aria-expanded": "false", onclick: () => setOpen(true) }, icon("eye"), count);
    const dockBtn = iconButton("dock", "Dock to the right: keep the panel open and move the page over", () => setDock(!docked), { class: "icon wp-dock", "aria-pressed": "false" });
  const closeBtn = iconButton("chevron", "Collapse the panel (Esc)", () => setOpen(false), { class: "icon" });
  const list = el("div", { class: "wp-body scroll" });
  const head = el("div", { class: "wp-head" }, el("b", {}, "Watch"), el("span", { class: "grow" }), dockBtn, closeBtn);
  const panel = el("aside", { class: "wp", "aria-label": "Watch panel" }, head, list);
  body.append(panel, handle);

  function setOpen(v, refocus = true) { open = v; store.set("watchOpen", v); layout(); if (v) { W.refresh(); V.refresh(); } else if (refocus) handle.focus?.(); }
  function setDock(v) { docked = v; store.set("watchDocked", v); layout(); }
  function layout() {
    panel.classList.toggle("on", open); panel.classList.toggle("docked", open && docked);
    body.classList.toggle("watch-docked", open && docked);
    handle.classList.toggle("hidden", open);
    handle.setAttribute("aria-expanded", String(open));
    dockBtn.setAttribute("aria-pressed", String(docked));
    if (open) { draw(); requestAnimationFrame(syncHead); }
    else head.style.height = "";
  }
  function pick(id) { section = section === id ? null : id; store.set("watchSection", section); draw(); }

  /** The panel's header line is level with the line under the collection bar beside it, whatever height that bar has (it wraps on narrow windows). */
  const ro = new ResizeObserver(() => syncHead());
  ro.observe(body.querySelector(".main") ?? body);
  let watchedBar = null;
  function syncHead() {
    const bar = document.querySelector(".main .bar");
    if (bar && bar !== watchedBar) { watchedBar = bar; ro.observe(bar); }   // the bar is rebuilt with each page; its own height is what changes when it wraps
    if (!open || !bar) { head.style.height = ""; head.style.minHeight = ""; syncSections(); return; }
    const h = bar.getBoundingClientRect().bottom - panel.getBoundingClientRect().top;
    const ok = h > 30 && h < 200;
    head.style.height = ok ? Math.round(h) + "px" : "";
    head.style.minHeight = ok ? "0" : "";
    syncSections();
  }
  addEventListener("resize", syncHead);

  /** The line under the first section title is level with the line under the endpoint header. Only that title grows; the rest keep their size. */
  let watchedEp = null;
  function syncSections() {
    const ep = document.querySelector(".main .ep-head");
    if (ep && ep !== watchedEp) { watchedEp = ep; ro.observe(ep); }
    const rows = [...list.querySelectorAll(".wp-sec-h")];
    for (const r of rows) r.style.height = "";
    if (!open || !ep || !rows.length) return;
    const natural = rows[0].offsetHeight;
    // 1 is the section's own line. Measured with the list scrolled to the top, which is where the two lines can meet.
    const h = ep.getBoundingClientRect().bottom - (rows[0].getBoundingClientRect().top + list.scrollTop) - 1;
    if (h < natural - 2 || h > natural + 90) return;   // a header wrapped over several lines is not worth following
    rows[0].style.boxSizing = "border-box"; rows[0].style.height = h + "px";
  }

  const currentEnv = W.currentEnvId;
  const effective = (items) => { const envs = [...new Set(items.map((w) => w.env))]; const want = filter ?? currentEnv(); return want === "all" || envs.includes(want) ? want : "all"; };
  /** Chips that filter a list by environment. A coloured border means selected; production reads as a warning by its text only. */
  const chips = (label, entries, selected, onpick) => el("div", { class: "wp-filter", role: "group", "aria-label": label },
    ...entries.map(([id, text, prod, tip]) => el("button", { type: "button", class: "chip wp-chip" + (prod ? " prod" : ""), "aria-pressed": String(selected === id), title: tip, onclick: () => onpick(id) }, text)));

  // ---------- watching ----------
  function watchRow(w, slotList) {
    const { parent, name } = W.parts(w);
    const c = W.compat(w, slotList);
    const ev = envById(w.env);
    const tip = `${collectionOf(w.collection)?.title ?? w.collection} / ${w.endpoint} · ${w.root} ${w.path} · ${ev?.name ?? w.env}${w.status ? " · " + w.status : ""}${w.at ? " · " + W.ageOf(w.at) : ""}`;
    const val = w.value === undefined ? "no value yet" : w.truncated ? String(w.value) : W.fmtValue(w.value);
    const more = moreButton(() => [
      { label: w.pinned ? "Unpin" : "Pin to top", run: () => W.pin(w, !w.pinned) },
      { label: "Copy value", run: () => copy(w.value === undefined ? "" : typeof w.value === "string" ? w.value : W.fmtValue(w.value)) },
      { label: "Copy path", run: () => copy(w.path) }, "-",
      { label: "Stop watching", danger: true, run: () => W.remove(w) }], w.id);
    return itemRow({ id: w.id, color: W.envColor(w.env), ok: c.ok, why: c.why, parentText: parent, parentTip: tip, name, valueText: val,
      valueClass: typeof w.value === "string" ? " str" : w.value == null ? " none" : "", valueTip: val + (w.at ? " · " + W.ageOf(w.at) : ""), note: w.note,
      use: () => W.use(w), more, go: () => c.ok && goTo(c.slot), pin: () => W.pin(w, !w.pinned) });
  }
  function watchingContent() {
    const items = W.watches();
    const envs = [...new Set(items.map((w) => w.env))];
    const f = effective(items), vis = items.filter((w) => f === "all" || w.env === f);
    const slotList = W.slots();
    const pinned = vis.filter((w) => w.pinned), rest = vis.filter((w) => !w.pinned);
    const out = [];
    if (envs.length > 1) out.push(chips("Filter by environment", ["all", ...envs].map((e) => { const ev = envById(e); return [e, e === "all" ? "All" : (ev?.name ?? e), !!ev?.production, e === "all" ? "Show every environment" : `Show only ${ev?.name ?? e}`]; }), f, (id) => { filter = id; draw(); }));
    if (pinned.length) out.push(el("div", { class: "wp-gl" }, el("span", {}, "Pinned"), el("span", {}, String(pinned.length))), el("div", { class: "wp-tbl" }, ...pinned.map((w) => watchRow(w, slotList))));
    if (rest.length) out.push(...(pinned.length ? [el("div", { class: "wp-gl" }, el("span", {}, "Watching"), el("span", {}, String(rest.length)))] : []), el("div", { class: "wp-tbl" }, ...rest.map((w) => watchRow(w, slotList))));
    if (!vis.length) out.push(el("div", { class: "wp-empty" }, items.length ? "Nothing watched in this environment." : "Nothing watched yet. Hover a value in a run result and use the eye icon after it."));
    return out;
  }

  // ---------- variables ----------
  function varRow(v, slotList) {
    const c = V.compat(v, slotList);
    const dyn = V.isDynamic(v.kind);
    const more = moreButton(() => [
      { label: "Edit", run: () => openVariableDialog({ variable: v, envId: currentEnv() }) },
      { label: dyn ? "Copy a new value" : "Copy value", run: async () => copy(String(await V.valueOf(v))) }, "-",
      { label: "Delete", danger: true, run: () => confirmDelete(v) }], v.id);
    const scopeName = v.scope === "global" ? "global" : (envById(v.env)?.name ?? v.env);
    return itemRow({ id: v.id, color: v.scope === "env" ? W.envColor(v.env) : null, ok: c.ok, why: c.why, parentText: `${scopeName} ›`, parentTip: `${V.KIND_LABEL[v.kind]} variable · ${v.scope === "global" ? "every environment" : "only in " + scopeName}`,
      name: v.name, valueText: V.describe(v), valueClass: dyn ? " none" : v.kind === "text" ? " str" : "", valueTip: V.describe(v), note: null,
      use: () => V.use(v), more, go: () => c.ok && goTo(c.slot) });
  }
  /** The variables the current filter chip lists: what the trash button in the section header removes. */
  function shownVars() {
    const f = vfilter ?? currentEnv();
    return V.variables().filter((v) => f === "all" || (f === "global" ? v.scope === "global" : v.scope === "env" && v.env === f))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  function variablesContent() {
    const all = V.variables(), env = currentEnv();
    const f = vfilter ?? env;
    const vis = shownVars();
    const out = [chips("Filter variables", [["all", "All", false, "Every variable"], ["global", "Global", false, "Only the ones for every environment"], ...visibleEnvs().map((e) => [e.id, e.name, !!e.production, `Only the ones for ${e.name}`])], f, (id) => { vfilter = id; draw(); })];
    const slotList = W.slots();
    if (vis.length) out.push(el("div", { class: "wp-tbl" }, ...vis.map((v) => varRow(v, slotList))));
    else out.push(el("div", { class: "wp-empty" }, all.length ? "No variable only for this environment. Global ones are under Global." : "No variables yet. Add one with + above: a value you reuse, or a GUID, random string, random number or timestamp made fresh each time."));
    return out;
  }
  function confirmDelete(v) {
    confirmRemove({ title: `Delete ${v.name}?`, keep: "Keep it", action: "Delete",
      text: `Delete the variable ${v.name}? This cannot be undone. Payloads that already hold its value are not changed.`, run: () => V.remove(v) });
  }

  function confirmClearVars() {
    const vis = shownVars(); if (!vis.length) return;
    const f = vfilter ?? currentEnv(), name = f === "all" ? "all environments" : f === "global" ? "global" : (envById(f)?.name ?? f);
    confirmRemove({ title: "Delete the listed variables?", action: "Delete all",
      text: `Delete the ${vis.length} variable${vis.length === 1 ? "" : "s"} listed (${name})? This cannot be undone. Watched parameters, runs and payloads are not touched.`,
      run: async () => { for (const v of vis) await V.remove(v); } });
  }

  // ---------- shared pieces ----------
  function moreButton(items, id) {
    const b = el("button", { type: "button", class: "wp-more", "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": "More actions", title: "More actions" }, icon("more"));
    b.addEventListener("click", (e) => { e.stopPropagation(); held = true; openMenu(b, items(), { onClose: () => { held = false; draw(); list.querySelector(`[data-wid="${id}"] .wp-more`)?.focus(); } }); });
    return b;
  }
  function itemRow(o) {
    const useBtn = el("button", { type: "button", class: "wp-use", disabled: o.ok ? null : true, title: o.why, onclick: (e) => { e.stopPropagation(); o.use(); } }, "Use");
    const r = el("div", { class: "wp-row" + (o.ok ? " can" : ""), style: o.color ? `--ec:var(--env-${o.color})` : "--ec:transparent", tabindex: "0", "data-wid": o.id,
      onclick: () => o.go?.(), onkeydown: (e) => { if (e.target === r && o.pin && (e.key === "p" || e.key === "P")) o.pin(); } },
      el("span", { class: "wp-par", title: o.parentTip }, el("bdi", {}, o.parentText)),
      el("span", { class: "wp-acts" }, useBtn, o.more),
      el("div", { class: "wp-l2" }, el("span", { class: "wp-kv" }, el("b", {}, o.name), el("span", { class: "wp-eq" }, " = "), el("span", { class: "wp-val" + o.valueClass, title: o.valueTip }, o.valueText)),
        o.note ? el("span", { class: "wp-msg", title: o.note }, icon("info"), o.note) : null));
    return r;
  }
  /** Moves the JSON on screen to the slot this item fits: the caret goes there, the line scrolls into view and a thin ring marks it. */
  function goTo(slot) {
    const ed = W.getTarget()?.editor; if (!ed) return;
    ed.view.dispatch({ selection: { anchor: slot.from }, effects: window.CM.EditorView.scrollIntoView(slot.from, { y: "center" }) });
    requestAnimationFrame(() => ed.flash(slot.from));
  }
  async function copy(t) { try { await navigator.clipboard.writeText(t); toast("Copied", "ok"); } catch { toast("Copy was blocked here", "fail"); } }

  function sectionBox(id, title, n, content, extra) {
    const isOpen = section === id;
    const hd = el("div", { class: "wp-sec-h" },
      el("button", { type: "button", class: "wp-sec-t", "aria-expanded": String(isOpen), onclick: () => pick(id) }, el("span", { class: "wp-caret" }, icon("chevron")), el("b", {}, title), el("span", { class: "wp-n" }, String(n))),
      extra ?? null);
    return el("section", { class: "wp-sec" + (isOpen ? " open" : "") }, hd, isOpen ? el("div", { class: "wp-sec-b" }, ...content()) : null);
  }
  function draw() {
    const items = W.watches();
    count.textContent = String(items.length); count.classList.toggle("hidden", !items.length);   // before the return: the handle shows it while the panel is collapsed
    if (!open || held) return;
    const clearW = iconButton("trash", "Clear all: stop watching every parameter", () => confirmClear(), { class: "icon del" });
    clearW.disabled = !items.length;
    const clearV = iconButton("trash", "Delete the variables listed here", () => confirmClearVars(), { class: "icon del" });
    clearV.disabled = !shownVars().length;
    const addVar = el("span", { class: "wp-sec-x" }, clearV, iconButton("plus", "New variable", () => openVariableDialog({ envId: currentEnv() }), { class: "icon wp-add" }));
    // A redraw replaces the rows; keep keyboard focus on the same control of the same row so a menu action or a refresh does not drop it to the page.
    const a = document.activeElement, row = a?.closest?.("[data-wid]"), cls = a?.classList?.contains("wp-more") ? ".wp-more" : a?.classList?.contains("wp-use") ? ".wp-use" : null;
    const was = row && list.contains(a) ? [row.dataset.wid, cls] : null;
    list.replaceChildren(
      sectionBox("watching", "Watching", items.length, watchingContent, el("span", { class: "wp-sec-x" }, clearW)),
      sectionBox("variables", "Variables", V.variables().length, variablesContent, addVar));
    syncSections();
    if (was) (was[1] ? list.querySelector(`[data-wid="${was[0]}"] ${was[1]}`) : list.querySelector(`[data-wid="${was[0]}"]`))?.focus();
  }
  function confirmClear() {
    const items = W.watches(); if (!items.length) return;
    const pins = items.filter((w) => w.pinned).length;
    confirmRemove({ title: "Clear all watched parameters?", action: "Clear all",
      text: `Stop watching all ${items.length} parameter${items.length === 1 ? "" : "s"}${pins ? ` (${pins} pinned)` : ""}? This cannot be undone. Your variables, runs, payloads and documentation are not touched.`,
      run: () => W.clearAll() });
  }

  // Updates: a list changed, the page in front changed (endpoint or environment), or the JSON the values would go into changed.
  W.onWatches(() => draw());
  V.onVariables(() => draw());
  W.onTarget(() => { if (open && !held) draw(); });
  onView(() => { filter = null; vfilter = null; draw(); requestAnimationFrame(syncHead); setTimeout(syncHead, 300); });
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !open || docked || menuOpen()) return;
    if (document.querySelector(".overlay, .pop") || e.target.closest?.(".cm-host")) return;
    setOpen(false);
  });
  // A floating panel gives way to a click elsewhere on the page. Docked is the "keep it open" choice, but under 1200px a docked panel
  // floats too (and has no dock button), so what counts is how it is drawn. Menus, dialogs and toasts belong to whatever opened them.
  const floating = () => getComputedStyle(panel).position === "fixed";
  const ours = (t) => !!t.closest?.(".wp, .wp-handle, .pm, .pop, .overlay, .toast, .dd-list, .tip");
  let downOutside = false;   // a text selection dragged out of the panel is not a click outside
  addEventListener("pointerdown", (e) => { downOutside = open && !menuOpen() && !document.querySelector(".overlay, .pop") && !ours(e.target); }, true);
  addEventListener("click", (e) => {
    const was = downOutside; downOutside = false;
    if (was && e.detail > 0 && open && floating()) setOpen(false, false);   // no refocus: the person is already somewhere else
  }, true);
  W.refresh().then(() => draw());
  V.refresh();
  layout();
}
