import { dot, el, api, icon, iconButton, toast, accentFold, store } from "./dom.js";
import { openModal, confirmRemove, checkRow } from "./modal.js";
import { openMenu } from "./popmenu.js";
import { selectField } from "./dropdown.js";
import { heldForEndpoint, onRunsChange } from "./history.js";
import { layout, childFolders } from "./order.js";
import { S, onTree, reload, select, setQuery, toggleOpen, envOf, visibleEnvs, collectionOf, colLabel, counterMode, isPinned, togglePin, unpinAll, selectScope } from "./state.js";
import { counts, countTip } from "./counts.js";
import { payloadNames, shownCount } from "./payload-index.js";
import { statusKind, profileStatus, editCollection, shareRow } from "./auth.js";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const METHOD_TIP = { GET: "GET: reads data and changes nothing", POST: "POST: creates something or performs an action", PUT: "PUT: replaces the whole thing", PATCH: "PATCH: changes part of it", DELETE: "DELETE: removes it", HEAD: "HEAD: like GET, headers only", OPTIONS: "OPTIONS: asks what is allowed" };
export const methodBadge = (m) => el("span", { class: "m " + m.toLowerCase(), "data-tip": METHOD_TIP[m] ?? m, role: "img", "aria-label": METHOD_TIP[m] ?? m }, m);

export function buildSidebar(root, workspaceName) {
  const search = el("input", { type: "search", placeholder: "Search endpoints", "aria-label": "Search endpoints", oninput: (e) => setQuery(e.target.value) });
  const list = el("div", { class: "side-list scroll" });
  root.append(
    el("div", { class: "side-head" }, el("div", { class: "side-search" }, search),
      // The workspace is what the collections below belong to; its + sits in the same column as the buttons on every row of the tree.
      el("div", { class: "ws-row" }, workspaceName, iconButton("plus", "New collection", newCollection))),
    list);
  let dragFrom = null;

  const move = async (name, d) => {
    const names = S.cols.map((c) => c.name); const i = names.indexOf(name); const j = i + d;
    if (j < 0 || j >= names.length) return;
    [names[i], names[j]] = [names[j], names[i]];
    await reorder(names);
  };
  const reorder = async (names) => { try { await api("/api/ui/collections/reorder", { names }); await reload({ force: true }); } catch (e) { toast(e.message, "fail"); } };

  function render() {
    const q = accentFold(S.q.trim());
    const pl = S.section === "payloads";
    root.classList.toggle("payload-mode", pl);
    search.placeholder = pl ? "Search endpoints and payloads" : "Search endpoints"; search.setAttribute("aria-label", search.placeholder);
    const match = (e, c) => !q || accentFold(`${c.name} ${c.title ?? ""} ${e.id} ${e.folder ?? ""} ${e.method} ${e.path} ${e.summary ?? ""} ${e.tags.join(" ")}${pl ? " " + payloadNames(c.name, e.id) : ""}`).includes(q);
    const out = [];
    S.cols.forEach((c, idx) => {
      const eps = c.endpoints.filter((e) => match(e, c));
      if (q && !eps.length) return;
      const open = q ? true : !!S.open[c.name];
      const env = envOf(c);
      const st = profileStatus(c, env?.id);
      const scoped = (folder) => pl && S.scope?.collection === c.name && S.scope.folder === folder;
      const head = el("div", { class: "col-head" + (scoped("") ? " pl-scope" : ""), draggable: "false", "data-name": c.name },
        el("span", { class: "grip only-wide", title: "Drag to reorder", draggable: "true",
          ondragstart: (e) => { dragFrom = c.name; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", c.name); },
          ondragend: () => { dragFrom = null; list.querySelectorAll(".drop-before,.drop-after").forEach((n) => n.classList.remove("drop-before", "drop-after")); } }, icon("grip")),
        el("button", { type: "button", class: "icon", style: "width:22px;height:22px", "aria-expanded": String(open), "aria-label": (open ? "Collapse " : "Expand ") + colLabel(c), title: (open ? "Collapse " : "Expand ") + colLabel(c), onclick: () => toggleOpen(c.name) }, el("span", { class: "caret" + (open ? " open" : "") }, icon("chevron"))),
        el("span", { class: "name ell", onclick: () => (pl ? openScope(c.name, c.name) : toggleOpen(c.name)), title: (c.title ? `${c.title} · ${c.name}` : c.name) + (c.description ? `\n${c.description}` : "") }, colLabel(c)),
        overlay(iconButton("plus", "New endpoint in " + colLabel(c), () => newEndpoint(c.name))),
        // The status dot lives in the indicator column and an empty slot holds the action column, so the dot lines up with the counts below it.
        ind(pl ? payloadChip(eps.reduce((n, e) => n + shownCount(c, e), 0)) : st ? dot(statusKind(st.status), `${st.profile.name} in ${env?.name}: ${st.status.replaceAll("_", " ")}`) : null),
        collectionMore(c, idx, move));
      if (!pl) dropTarget(head, c.name, "");   // an endpoint dropped on the collection name goes to its top level
      head.addEventListener("dragover", (e) => {
        if (!dragFrom || dragFrom === c.name) return;
        e.preventDefault();
        const r = head.getBoundingClientRect(); const before = e.clientY < r.top + r.height / 2;
        head.classList.toggle("drop-before", before); head.classList.toggle("drop-after", !before);
      });
      head.addEventListener("dragleave", () => head.classList.remove("drop-before", "drop-after"));
      head.addEventListener("drop", (e) => {
        e.preventDefault();
        const before = head.classList.contains("drop-before");
        head.classList.remove("drop-before", "drop-after");
        if (!dragFrom || dragFrom === c.name) return;
        const names = S.cols.map((x) => x.name).filter((n) => n !== dragFrom);
        names.splice(names.indexOf(c.name) + (before ? 0 : 1), 0, dragFrom);
        reorder(names);
      });
      const body = open ? tree(c, eps, q) : [];
      if (open && !eps.length && !(c.folders ?? []).length) body.push(el("div", { class: "hint empty-col" }, "No endpoints yet. Use + to add one."));
      out.push(el("div", { class: "col" }, head, ...body));
    });
    if (!out.length) out.push(el("div", { class: "empty" }, !S.loaded ? "Loading collections…" : q ? "No endpoint matches." : "No collections yet. Use + next to the workspace name to create one and start documenting an API."));
    const top = list.scrollTop;
    list.replaceChildren(...out);
    list.scrollTop = top;
  }
  onTree(render);
  onRunsChange(render);   // a run, a removed result or Clear changes the chips
  render();
}

/** A name clicked in the Payloads tab shows what is under it, and opens the row (the caret is what folds it). */
function openScope(key, collection, folder = "") { S.open[key] = true; store.set("openCols", S.open); selectScope(collection, folder); }

/** Every row ends in the same two fixed columns, so a count, a key, a status dot and a button line up down the whole list: the indicator column and the action column. */
const ind = (...kids) => { const k = kids.filter(Boolean); return k.length ? el("span", { class: "ind" }, ...k) : null; };   // no element, no width, when there is nothing to show: a name keeps the room

/** A tool that appears over the end of the name on hover or focus, taking no room of its own (a zero-width anchor). Not shown on touch: the row's "..." menu has the same action. */
const overlay = (btn) => el("span", { class: "ovl hover-only" }, btn);

/** The Payloads tab's counter: every chip the list would show, saved, history and examples. Nothing when none. */
function payloadChip(n) {
  if (!n) return null;
  const tip = `${n} payload${n === 1 ? "" : "s"}`;
  return el("span", { class: "ep-runs", "data-tip": tip, role: "img", "aria-label": tip }, String(n));
}

/** A login endpoint has no run history (it is run with Log in), so the slot at the right of the row, where other endpoints show their count, holds a key. */
function loginMark() {
  const tip = "Login endpoint: you run it with Log in, never the agent";
  return el("span", { class: "ep-lock", "data-tip": tip, role: "img", "aria-label": "Login endpoint" }, icon("key"));
}

/** A quiet count pill. The same look for a folder and an endpoint; the tooltip says what it counts. Nothing when zero. */
function countChip(kind, mode, n) {
  if (!n) return null;
  const tip = countTip(kind, mode, n);
  return el("span", { class: "ep-runs", "data-tip": tip, role: "img", "aria-label": tip }, String(n));
}

function newCollection() {
  const title = el("input", { placeholder: "Shop API v2", autocomplete: "off" });
  const id = el("input", { class: "mono-input", placeholder: "shop-api-v2", autocomplete: "off", spellcheck: "false" });
  const desc = el("input", { placeholder: "Optional" });
  const envSel = selectField(visibleEnvs().map((e) => ({ value: e.id, label: e.name })), visibleEnvs()[0]?.id);
  const prefix = el("input", { class: "mono-input", placeholder: "/v2 (optional)" });
  const share = shareRow(false);
  const err = el("div", { class: "chip fail hidden" });
  // The id is the folder name and the key for logins and flows, so it is a plain lowercase slug. It follows the name until the person types their own.
  let own = false;
  const slug = (t) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  title.addEventListener("input", () => { if (!own) id.value = slug(title.value); });
  id.addEventListener("input", () => { own = id.value !== ""; });
  openModal({
    title: "New collection", height: 520,
    body: [el("label", { class: "field" }, el("span", {}, "Name"), title, el("span", { class: "hint" }, "What you see in the list. Any characters; you can rename it later.")),
      el("label", { class: "field" }, el("span", {}, "Id"), id, el("span", { class: "hint" }, "Folder name and the key for logins and flows. Lowercase, no spaces. It cannot change later.")),
      el("label", { class: "field" }, el("span", {}, "Description"), desc),
      el("label", { class: "field" }, el("span", {}, "Environment"), envSel.node, el("span", { class: "hint" }, "Where requests go. The URLs live in Settings, Environments.")),
      el("label", { class: "field" }, el("span", {}, "Path prefix"), prefix), share.node, err],
    actions: ({ close }) => [el("button", { type: "button", onclick: close }, "Cancel"), el("button", { type: "button", class: "primary", onclick: async () => {
      try {
        const r = await api("/api/ui/collections/create", { title: title.value.trim(), name: id.value.trim(), description: desc.value.trim(), environment: envSel.select.value, base_path: prefix.value.trim(), share_login: share.c.checked });
        close(); S.open[r.name] = true; store.set("openCols", S.open); await reload({ force: true }); toast("Collection created", "ok");
      } catch (e) { err.textContent = e.message; err.classList.remove("hidden"); }
    } }, "Create")],
  });
}

/** orders.list, orders.get, orders.create ... guessed from the method and path so the human only corrects it. */
export function suggestId(method, path) {
  const segs = path.split("/").filter(Boolean);
  const words = segs.filter((s) => !s.startsWith("{") && !/^v\d+$/i.test(s)).map((s) => s.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase()).filter(Boolean);
  if (!words.length) return "";
  const last = segs[segs.length - 1] ?? "";
  const onItem = last.startsWith("{");           // /orders/{id}
  const action = !onItem && method !== "GET" && method !== "DELETE" && segs.length > 1 && segs[segs.length - 2].startsWith("{"); // POST /orders/{id}/pay
  if (action) return `${words.slice(0, -1).join("_") || words[0]}.${words[words.length - 1]}`;
  const verb = { GET: onItem ? "get" : "list", POST: "create", PUT: "update", PATCH: "update", DELETE: "delete", HEAD: "head", OPTIONS: "options" }[method] ?? method.toLowerCase();
  return `${words.join("_")}.${verb}`;
}

export function newEndpoint(collection, folder = "") {
  const col = collectionOf(collection);
  const folderBox = folderPicker(collection, folder);
  const id = el("input", { placeholder: "orders.create", class: "mono-input", autocomplete: "off" });
  const method = selectField(METHODS, "GET");
  const path = el("input", { placeholder: "/orders/{orderId}", class: "mono-input" });
  const summary = el("input", { placeholder: "Create a draft order" });
  const BODIES = [{ value: "none", label: "No body" }, { value: "json", label: "JSON" }, { value: "multipart", label: "Form: multipart/form-data" }, { value: "urlencoded", label: "Form: x-www-form-urlencoded" }];
  const body = selectField(BODIES, "none");
  const err = el("div", { class: "chip fail hidden" });
  const login = checkRow("This is a login endpoint", "Marks it role: login with username and password fields, so only you can run it. Log in from the bar above the endpoint.");
  const wire = checkRow("Use it as this collection's login", "Adds a login profile that sends the token as a Bearer header. Edit the profile in the collection file if your API differs.");
  const hasProfile = (col?.profiles?.length ?? 0) > 0;
  const noPrefix = checkRow("Ignore the collection path prefix" + (col?.base_path ? ` (${col.base_path})` : ""), "Use when this endpoint sits outside the prefix, like a login at /api/login while the rest is under /v3.");
  noPrefix.c.disabled = !col?.base_path;
  // The id follows method and path until the human types their own; the body follows the method until they pick one.
  let own = false, bodyOwn = false;
  const suggest = () => { if (!own) id.value = login.c.checked ? "auth.login" : suggestId(method.select.value, path.value.trim()); };
  const bodyFollows = () => { if (bodyOwn || login.c.checked) return; body.select.value = ["GET", "HEAD", "DELETE", "OPTIONS"].includes(method.select.value) ? "none" : "json"; body.select.syncDropdown?.(); };
  id.addEventListener("input", () => { own = id.value !== ""; });
  path.addEventListener("input", suggest);
  method.select.addEventListener("change", () => { suggest(); bodyFollows(); });
  body.select.addEventListener("change", () => { bodyOwn = true; });
  const syncLogin = () => {
    wire.c.disabled = !login.c.checked || hasProfile; wire.c.checked = login.c.checked && !hasProfile;
    if (login.c.checked) {
      if (method.select.value === "GET") { method.select.value = "POST"; method.select.syncDropdown?.(); }
      if (body.select.value === "none") { body.select.value = "json"; body.select.syncDropdown?.(); }
      if (!id.value || !own) { id.value = "auth.login"; }
    }
  };
  login.c.addEventListener("change", syncLogin);
  syncLogin();
  const field = (lbl, node, hint) => el("label", { class: "field" }, el("span", {}, lbl), node, hint ? el("span", { class: "hint" }, hint) : null);
  openModal({
    title: `New endpoint in ${colLabel(collection)}`, height: 660,
    body: [login.node, field("Method", method.node), field("Path", path), field("Request body", body.node, "A form body shows one input per field when you run it. You fill in the fields in Edit."),
      el("label", { class: "field" }, el("span", {}, "Id"), id, el("span", { class: "hint" }, "A short stable name flows and the agent use to refer to this endpoint, like orders.create. Suggested from the method and path; type your own to override. It cannot change later.")),
      field("Summary", summary), el("label", { class: "field" }, el("span", {}, "Folder"), folderBox.node, el("span", { class: "hint" }, "Optional. Groups the endpoint in the list; it does not change its id or URL.")), noPrefix.node, wire.node,
      el("div", { class: "hint" }, "New endpoints need a human to run (requires_human) until you decide otherwise."), err],
    actions: ({ close }) => [el("button", { type: "button", onclick: close }, "Cancel"), el("button", { type: "button", class: "primary", onclick: async () => {
      try {
        const r = await api("/api/ui/endpoint/create", { collection, id: id.value.trim(), method: method.select.value, path: path.value.trim(), summary: summary.value.trim(), folder: folderBox.get(),
          body: body.select.value, login: login.c.checked, no_prefix: noPrefix.c.checked && !noPrefix.c.disabled, wire_login: wire.c.checked && !wire.c.disabled });
        close(); for (let p = folderBox.get(); p; p = parentOf(p)) S.open[folderKey({ name: collection }, p)] = true; store.set("openCols", S.open);
        await reload({ force: true }); select(collection, r.id); toast(r.wired ? "Endpoint added and set as the login" : "Endpoint added", "ok");
      } catch (e) { err.textContent = e.message; err.classList.remove("hidden"); }
    } }, "Add")],
  });
}


// ---------- folders ----------
// Tree indentation. The base (--tree-base on .col, in app.css) is where a collection's children start: one level (14px) right of the collection's caret.
// It differs between the wide layout, where the row begins with a drag grip, and the drawer, where the grip is hidden, so it is a CSS variable the media
// query changes rather than a number here. Each folder level adds LEVEL. An endpoint has no caret, so its badge lines up with the names of the folders beside it.
const LEVEL = 14, NAME_OFFSET = 26;
const folderPad = (depth) => `calc(var(--tree-base) + ${depth * LEVEL}px)`;
const endpointPad = (depth) => `calc(var(--tree-base) + ${depth * LEVEL + NAME_OFFSET}px)`;
const parentOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const folderKey = (c, p) => `${c.name}/${p}`;   // a collection name never contains "/", so keys cannot clash

/** One collection's rows: at each level the folders first, then the loose endpoints. A search opens every folder that holds a match. */
function tree(c, eps, q) {
  const all = new Set(q ? [] : (c.folders ?? []));
  for (const e of eps) for (let p = e.folder ?? ""; p; p = parentOf(p)) all.add(p);
  // On the Payloads tab the numbers are saved payloads, and a folder's is the sum of the rows under it.
  const pl = S.section === "payloads";
  const stored = new Map(eps.map((e) => [e.id, pl ? shownCount(c, e) : 0]));   // narrowed by the search and the days chosen
  const mode = pl ? "payloads" : counterMode();
  const num = counts(eps, (id) => (pl ? stored.get(id) : heldForEndpoint(c.name, id)), pl ? "history" : mode);
  const lay = layout(eps, (id) => isPinned(c.name, id));
  const level = (parent, depth) => {
    const rows = [];
    for (const p of childFolders(all, parent)) {
      const open = q ? true : !!S.open[folderKey(c, p)];
      const name = p.slice(p.lastIndexOf("/") + 1);
      const foldRow = el("div", { class: "fold" + (pl && S.scope?.collection === c.name && S.scope.folder === p ? " pl-scope" : ""), style: `padding-left:${folderPad(depth)}` },
        el("button", { type: "button", class: "icon", style: "width:22px;height:22px", "aria-expanded": String(open), "aria-label": (open ? "Collapse " : "Expand ") + name, title: (open ? "Collapse " : "Expand ") + p, onclick: () => toggleOpen(folderKey(c, p)) },
          el("span", { class: "caret" + (open ? " open" : "") }, icon("chevron"))),
        el("span", { class: "name ell", onclick: () => (pl ? openScope(folderKey(c, p), c.name, p) : toggleOpen(folderKey(c, p))), title: p }, name),
        overlay(iconButton("plus", "New endpoint in " + p, () => newEndpoint(c.name, p))),
        ind(pl ? payloadChip(num.folder.get(p)) : countChip("folder", mode, num.folder.get(p))),
        pl ? null : folderMore(c, p));
      if (!pl) dropTarget(foldRow, c.name, p);
      rows.push(foldRow);
      if (open) rows.push(...level(p, depth + 1));
    }
    for (const e of lay.byFolder.get(parent) ?? []) rows.push(endpointRow(c, e, depth, false, mode, num));
    return rows;
  };
  // Pinned endpoints go to the top of the collection, flat and A to Z by id whichever folder they live in. Unpinning puts one back in its folder, because the folder is where the file is.
  const pinned = lay.pinned;
  const head = pinned.length ? [el("div", { class: "pin-label" }, icon("pin"), "Pinned"), ...pinned.map((e) => endpointRow(c, e, 0, true, mode, num)), el("div", { class: "pin-sep", "aria-hidden": "true" })] : [];
  return [...head, ...level("", 0)];
}

/** One endpoint row. The pin button is a sibling of the row button (a button cannot sit inside a button): shown on hover or focus for a mouse,
 * always on touch, and always while pinned, since what shows state is never hidden. */
function endpointRow(c, e, depth, pinnedRow = false, mode = "history", num = { endpoint: new Map() }) {
  const pinned = isPinned(c.name, e.id);
  const where = e.folder ? ` (in ${e.folder})` : "";
  return el("div", { class: "ep-wrap" + (pinned ? " pinned" : ""), draggable: S.section === "payloads" ? "false" : "true",
    ondragstart: (ev) => { dragEp = { collection: c.name, id: e.id, folder: e.folder ?? "" }; ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", e.id); ev.currentTarget.classList.add("dragging"); },
    ondragend: clearDrop },
    el("button", { type: "button", class: "ep" + (e.role === "login" ? " login" : ""), style: `padding-left:${endpointPad(depth)}`, "aria-current": String(!(S.section === "payloads" && S.scope) && S.sel?.collection === c.name && S.sel?.endpoint === e.id), title: (e.summary ?? e.path) + (pinnedRow ? where : ""), onclick: () => { select(c.name, e.id); document.querySelector("aside.side")?.classList.remove("open"); } },
      methodBadge(e.method), el("span", { class: "id ell" }, e.id), ind(e.role === "login" ? loginMark() : mode === "payloads" ? payloadChip(num.endpoint.get(e.id)) : countChip("endpoint", mode, num.endpoint.get(e.id)))),
    iconButton("pin", pinned ? `Unpin ${e.id}` : `Pin ${e.id} to the top`, () => togglePin(c.name, e.id), { "aria-pressed": String(pinned), class: "icon ep-pin act" }));
}

/** The same rule the server applies, so a bad folder name is caught before anything is saved. Returns a message, or "" when fine. */
export function folderProblem(path) {
  if (!path) return "";
  const parts = path.split("/");
  if (parts.length > 4) return "Folders can be nested at most 4 levels deep.";
  const bad = parts.find((p) => !/^[a-z0-9][a-z0-9_-]*$/.test(p));
  return bad === undefined ? "" : `Invalid folder name "${bad}". Use lowercase letters, digits, - and _, separated by /.`;
}

/** A text box for a folder path with the existing folders as buttons under it, so a new folder is just a new name. Not a closed list. */
export function folderPicker(collection, value = "") {
  const input = el("input", { class: "mono-input", value, placeholder: "none (top level), or auth, or shop/orders", autocomplete: "off", spellcheck: "false", "aria-label": "Folder" });
  const known = collectionOf(collection)?.folders ?? [];
  const chips = el("div", { class: "row", style: "flex-wrap:wrap;gap:4px" }, ...known.map((p) => el("button", { type: "button", class: "chip", title: "Use folder " + p, onclick: () => { input.value = p; input.dispatchEvent(new Event("input", { bubbles: true })); } }, p)));
  return { input, node: el("div", { style: "display:grid;gap:6px" }, input, known.length ? chips : null), get: () => input.value.trim().replace(/^\/+|\/+$/g, "") };
}

/** The "..." menu of a folder row: the less common actions, Delete among them, away from the + that is clicked all the time. Also reachable by keyboard and on touch. */
/** The collection's less common actions in one menu, in the action column like a folder's: new endpoint, new folder, its details, and moving it up or down. */
function collectionMore(c, idx, move) {
  const label = `More actions for ${colLabel(c)}`;
  const b = el("button", { type: "button", class: "icon act", title: label, "aria-label": label, "aria-haspopup": "menu", "aria-expanded": "false" }, icon("more"));
  b.addEventListener("click", (e) => { e.stopPropagation(); openMenu(b, [
    { label: "New endpoint", run: () => newEndpoint(c.name) },
    { label: "New folder", run: () => newFolder(c.name) },
    { label: "Details", run: () => editCollection(c.name) },
    ...(idx > 0 || idx < S.cols.length - 1 ? ["-"] : []),
    ...(idx > 0 ? [{ label: "Move up", run: () => move(c.name, -1) }] : []),
    ...(idx < S.cols.length - 1 ? [{ label: "Move down", run: () => move(c.name, 1) }] : [])]); });
  return b;
}

function folderMore(c, p) {
  const b = el("button", { type: "button", class: "icon", title: `More actions for ${p}`, "aria-label": `More actions for ${p}`, "aria-haspopup": "menu", "aria-expanded": "false" }, icon("more"));
  b.classList.add("act");
  b.addEventListener("click", (e) => { e.stopPropagation(); openMenu(b, [
    { label: "New endpoint here", run: () => newEndpoint(c.name, p) },
    { label: "New subfolder here", run: () => newFolder(c.name, p) }, "-",
    { label: "Delete folder", danger: true, run: () => confirmDeleteFolder(c, p) }]); });
  return b;
}

export function newFolder(collection, parent = "") {
  const picker = folderPicker(collection, parent ? parent + "/" : "");
  const err = el("div", { class: "chip fail hidden" });
  openModal({
    title: `New folder in ${colLabel(collection)}`, height: 300,
    body: [el("label", { class: "field" }, el("span", {}, "Folder"), picker.node, el("span", { class: "hint" }, "Lowercase letters, digits, - and _. Use a/b for a folder inside a folder. Folders only group endpoints; ids stay unique across the collection.")), err],
    actions: ({ close }) => [el("button", { type: "button", onclick: close }, "Cancel"), el("button", { type: "button", class: "primary", onclick: async () => {
      try { const r = await api("/api/ui/folder/create", { collection, folder: picker.get() }); close(); for (let p = r.folder; p; p = parentOf(p)) S.open[folderKey({ name: collection }, p)] = true; store.set("openCols", S.open); await reload({ force: true }); toast("Folder created", "ok"); }
      catch (e) { err.textContent = e.message; err.classList.remove("hidden"); }
    } }, "Create")],
  });
}

export function confirmDeleteFolder(c, folder) {
  const collection = c.name;
  // What would go: every endpoint at any depth, and the folders under it. The server checks again and refuses if a login or a flow uses one.
  const inside = (c.endpoints ?? []).filter((e) => (e.folder ?? "") === folder || (e.folder ?? "").startsWith(folder + "/"));
  const subs = (c.folders ?? []).filter((p) => p.startsWith(folder + "/"));
  const empty = !inside.length && !subs.length;
  const list = inside.slice(0, 8).map((e) => e.id).join(", ") + (inside.length > 8 ? `, and ${inside.length - 8} more` : "");
  confirmRemove({
    title: `Delete folder ${folder}?`, keep: empty ? "Keep it" : "Keep them", action: empty ? "Delete" : `Delete ${inside.length} endpoint${inside.length === 1 ? "" : "s"}`,
    body: empty
      ? el("p", {}, "The folder is empty, so no endpoint is lost. This cannot be undone, and nothing else is touched.")
      : el("div", { style: "display:grid;gap:8px" },
          el("p", {}, `This deletes ${inside.length} endpoint${inside.length === 1 ? "" : "s"}${subs.length ? ` and ${subs.length} folder${subs.length === 1 ? "" : "s"} inside it` : ""}.`),
          inside.length ? el("p", { class: "hint mono", style: "overflow-wrap:anywhere" }, list) : null,
          el("p", { class: "hint" }, "The files move to the .trash folder of your workspace, with their saved payloads and history, so they can be restored by hand for 30 days. Run history, learned schemas and logins are not touched. It is refused if a login profile or a flow uses one of them.")),
    run: async () => {
      try {
        const r = await api("/api/ui/folder/delete", { collection, folder, with_endpoints: !empty });
        unpinAll(collection, inside.map((e) => e.id)); await reload({ force: true }); toast(r.endpoints ? `Folder deleted with ${r.endpoints} endpoint${r.endpoints === 1 ? "" : "s"}` : "Folder deleted", "ok");
      } catch (e) { toast(e.message, "fail"); }
    },
  });
}


// ---------- drag an endpoint into a folder (inside its own collection) ----------
let dragEp = null;   // { collection, id, folder } while an endpoint row is being dragged
const canDrop = (collection, folder) => !!dragEp && dragEp.collection === collection && dragEp.folder !== folder;

/** Makes a row accept a dragged endpoint of the same collection. Another collection's endpoint is refused: a move stays inside its collection. */
function dropTarget(node, collection, folder) {
  node.addEventListener("dragover", (e) => { if (!canDrop(collection, folder)) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; node.classList.add("drop-into"); });
  node.addEventListener("dragleave", (e) => { if (!node.contains(e.relatedTarget)) node.classList.remove("drop-into"); });
  node.addEventListener("drop", (e) => {
    node.classList.remove("drop-into");
    if (!canDrop(collection, folder)) return;
    e.preventDefault();
    const d = dragEp; dragEp = null;
    moveEndpoint(d.collection, d.id, folder);
  });
}
const clearDrop = () => { dragEp = null; document.querySelectorAll(".drop-into,.dragging").forEach((n) => n.classList.remove("drop-into", "dragging")); };

/** Moves an endpoint to a folder ("" is the top level). Same call as Edit, Folder, so the id and everything keyed by it stay put. */
async function moveEndpoint(collection, id, folder) {
  try {
    const g = await api(`/api/ui/endpoint?collection=${encodeURIComponent(collection)}&id=${encodeURIComponent(id)}`);
    await api("/api/ui/endpoint/move", { collection, id, folder, base_hash: g.hash });
    for (let p = folder; p; p = parentOf(p)) S.open[folderKey({ name: collection }, p)] = true;
    store.set("openCols", S.open);
    await reload({ force: true });
    toast(`Moved ${id} to ${folder || "the top level"}`, "ok");
  } catch (e) { toast(e.message, "fail"); }
}
