import { el, api, toast, icon, iconButton, store, tooltip, TOKEN, statusWord } from "./dom.js";
import { createEditor, sweepEditors } from "./editor.js";
import { jsonViewer } from "./jsonview.js";
import { selectField } from "./dropdown.js";
import { S, setTab, reload, onView, onTree, setLeaveCheck, collectionOf, isPinned, togglePin, unpinAll } from "./state.js";
import { collectionBar } from "./auth.js";
import { confirmRemove } from "./modal.js";
import { methodBadge, folderPicker, folderProblem } from "./sidebar.js";
import { createRunner, payloadTools } from "./runner.js";
import { attachWatchTools } from "./watch-editor.js";
import * as Watch from "./watch.js";
import { runsFor, addRun, dropRun, onRunsCleared } from "./history.js";
import { renderSchema } from "./schema.js";
import { renderPayloads, showPayload } from "./payloads.js";

const MARKS = ["human_verified", "do_not_modify", "needs_review"];
const TABS = [["docs", "Docs"], ["schema", "Schema"]];

// ---------- helpers shared by tabs ----------
/** Flattens a JSON Schema to table rows. Composition keywords are shown, not resolved. */
export function schemaRows(schema, path = "", required = true, out = []) {
  if (!schema || typeof schema !== "object") return out;
  const t = Array.isArray(schema.type) ? schema.type.join(" | ") : schema.type ?? (schema.enum ? "enum" : schema.oneOf ? "oneOf" : schema.anyOf ? "anyOf" : "");
  if (path) out.push({ path, type: t + (schema.format ? ` (${schema.format})` : ""), required,
    note: [schema.enum && "one of: " + schema.enum.join(", "), schema.readOnly && "read-only", schema.minimum !== undefined && "min " + schema.minimum, schema.description].filter(Boolean).join(" · ") });
  for (const [k, v] of Object.entries(schema.properties ?? {})) schemaRows(v, path ? `${path}.${k}` : k, (schema.required ?? []).includes(k), out);
  if (schema.items && typeof schema.items === "object") schemaRows(schema.items, path + "[]", true, out);
  for (const key of ["oneOf", "anyOf"]) (schema[key] ?? []).forEach((s, i) => schemaRows(s, `${path}<${key} ${i + 1}>`, false, out));
  return out;
}
export function schemaTable(schema, { link } = {}) {
  const rows = schemaRows(schema);
  if (!rows.length) return el("div", { class: "hint" }, schema && Object.keys(schema).length ? "Schema has no named fields." : "No schema declared yet. Run the endpoint and promote what the Schema tab learns.");
  return el("div", { class: "box scroll", style: "padding:0;max-height:320px" }, el("table", { class: "t" },
    el("thead", {}, el("tr", {}, ...["Field", "Type", "Required", "Notes"].map((h) => el("th", {}, h)))),
    el("tbody", {}, ...rows.map((r) => el("tr", { "data-path": r.path, class: link ? "sync-row" : null, onclick: link ? () => link(r.path) : null }, el("td", { class: "mono" }, r.path), el("td", { class: "mono" }, r.type), el("td", {}, r.required ? "yes" : "no"), el("td", { class: "muted" }, r.note))))));
}
export { jsonViewer };
export function chipsInput(values, onChange, { placeholder = "Add", suggestions } = {}) {
  let list = [...values];
  const box = el("div", { class: "row", style: "height:36px;overflow:auto;border:1px solid var(--border);border-radius:5px;background:var(--code-bg);padding:3px 6px;flex-wrap:nowrap" });
  const input = el("input", { placeholder, "data-enter": "own", style: "border:0;background:transparent;min-width:80px;padding:2px 4px", "aria-label": placeholder });
  const draw = () => box.replaceChildren(...list.map((v) => el("span", { class: "chip", style: "flex:none" }, v, el("span", { class: "x", role: "button", "aria-label": "Remove " + v, onclick: () => { list = list.filter((x) => x !== v); draw(); onChange(list); } }, "×"))), input);
  input.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === ",") && input.value.trim()) { e.preventDefault(); const v = input.value.trim(); if (!list.includes(v)) { list.push(v); onChange(list); } draw(); box.querySelector("input").focus(); }
    else if (e.key === "Backspace" && !input.value && list.length) { list.pop(); draw(); onChange(list); box.querySelector("input").focus(); }
  });
  draw();
  return box;
}

// ---------- the endpoint page ----------
let current = null; // { key, destroy[] }
let barHost = null;
export function buildMain(root) {
  // The collection bar follows login state, which changes without the endpoint page being rebuilt.
  onTree(() => { if (barHost && S.sel) barHost.replaceChildren(collectionBar(S.sel.collection)); });
  const render = () => {
    current?.destroy.forEach((d) => d()); current = null;
    if (S.section === "payloads") { barHost = null; renderPayloads(root); return; }
    if (S.sel && !S.cols.length) return; // still loading; the first reload re-renders
    if (!S.sel) { root.replaceChildren(el("div", { class: "empty" }, "Select an endpoint on the left, or create a collection to start.")); return; }
    renderEndpoint(root);
  };
  onView(render);
  render();
}

async function renderEndpoint(root) {
  setLeaveCheck(null);   // a fresh page has no unsaved edits
  const { collection, endpoint } = S.sel;
  const key = collection + "/" + endpoint;
  const ctx = { key, destroy: [] };
  current = ctx;
  let data;
  try { data = await api(`/api/ui/endpoint?collection=${encodeURIComponent(collection)}&id=${encodeURIComponent(endpoint)}`); }
  catch (e) { if (current === ctx) root.replaceChildren(el("div", { class: "empty" }, e.message)); return; }
  if (current !== ctx) return; // the user moved on while we waited

  const tab = TABS.some(([id]) => id === S.tab) ? S.tab : "docs"; // an older saved tab (Try, YAML) now lives in Docs
  const tabs = el("div", { class: "tabs-in", role: "tablist" }, ...TABS.map(([id, label]) => el("button", { type: "button", role: "tab", "aria-selected": String(tab === id), onclick: () => setTab(id) }, label)));
  const pane = el("div", { class: "pane scroll" });
  const inner = el("div", { class: "inner" });
  pane.append(inner);
  barHost = el("div", {}, collectionBar(collection));
  const ep = data.endpoint;
  // Title and actions sit above the scrolling pane, so they stay in view and Save/Cancel never drift down the page.
  const actions = el("div", { class: "ep-actions" });
  const setActions = (...nodes) => actions.replaceChildren(...nodes.filter(Boolean));
  root.replaceChildren(barHost, el("div", { class: "ep-head" }, header(ep, collection), tabs, actions), pane);
  sweepEditors();   // the previous page's editors are detached now; free their listeners
  const reloadPage = async () => { await reload({ force: true }); renderEndpoint(root); };
  if (tab === "schema") renderSchema(inner, { collection, ep, ctx, reloadPage });
  else renderDocs(inner, { collection, data, reloadPage, setActions, ctx });
}

/** What the title row's tooltip shows: summary, description, then anything else worth a glance. Nothing when there is none. */
function infoTip(ep) {
  const kids = [];
  if (ep.summary) kids.push(el("div", { class: "tip-summary" }, ep.summary));
  if (ep.description) kids.push(el("div", { class: "tip-desc" }, ep.description));
  if ((ep.tags ?? []).length) kids.push(el("div", { class: "row" }, ...ep.tags.map((t) => el("span", { class: "chip" }, t))));
  if (ep.notes) kids.push(el("div", { class: "tip-desc" }, ep.notes));
  if (ep.provenance) kids.push(el("div", { class: "hint" }, `Source: ${ep.provenance.source ?? "unknown"}${ep.provenance.confidence ? " · confidence " + ep.provenance.confidence : ""}`));
  return kids;
}

/** Pin to the top of the collection, from the endpoint page too, for touch and keyboard users and so the state is visible here. */
function pinButton(collection, ep) {
  const b = el("button", { type: "button", class: "icon" }, icon("pin"));
  const sync = () => { const on = isPinned(collection, ep.id); b.setAttribute("aria-pressed", String(on)); b.title = b.ariaLabel = on ? `Unpin ${ep.id}` : `Pin ${ep.id} to the top of ${collection}`; };
  b.addEventListener("click", () => { togglePin(collection, ep.id); sync(); });
  sync();
  return b;
}

function header(ep, collection) {
  return tooltip(el("div", { class: "title", "aria-label": "Endpoint details" }, methodBadge(ep.method), el("h2", { class: "ell" }, ep.path), el("span", { class: "hint mono" }, ep.id),
    el("span", { class: "chip" }, ep.status ?? "draft"), ep.safety ? el("span", { class: "chip" + (ep.safety === "destructive" ? " fail" : "") }, ep.safety) : null,
    el("span", { class: "chip" + (ep.requires_human === false ? "" : " warn"), title: ep.requires_human === false ? "The agent may run this without asking, in non-production, because it is a declared read." : "The agent must ask a human before running this." }, ep.requires_human === false ? "agent may run" : "needs human"),
    ep.role ? el("span", { class: "chip warn" }, ep.role) : null,
    ...(ep.marks ?? []).map((m) => el("span", { class: "chip ok" }, m)), pinButton(collection, ep)), () => infoTip(ep));
}

// ---------- the sections: Info (the endpoint's own description), Header (HTTP headers), Payload, Response ----------
/** Keys that belong to Info. Everything else in the file is Payload (request, examples) or Response (responses). */
const INFO_KEYS = ["method", "path", "base_path", "summary", "description", "tags", "status", "requires_human", "safety", "role", "auth", "marks", "notes", "provenance"];
/** The ones the Info form has fields for; the rest are only reachable through Raw. */
const FORM_KEYS = ["method", "path", "base_path", "role", "summary", "description", "tags", "status", "requires_human", "safety", "marks", "notes"];

// Open/closed and Form/Raw are remembered per section, not per endpoint, so the page looks the same wherever you go.
const DEFAULTS = { info: { open: false, mode: "form" }, headers: { open: false, mode: "form" }, payload: { open: true, mode: "raw" }, response: { open: false, mode: "raw" } };
// "info" was called "header" in earlier versions; read the old key so nobody's fold state resets.
const secState = (id) => { const all = store.get("sections", {}); return { ...DEFAULTS[id], ...((id === "info" ? all.info ?? all.header : all[id]) ?? {}) }; };
const setSec = (id, patch) => store.set("sections", { ...store.get("sections", {}), [id]: { ...secState(id), ...patch } });

// Your runs from this page are held in the browser (history.js) and survive a refresh; the agent's runs are in the Schema tab and the audit log.
const timeOf = (d) => d.toLocaleTimeString([], { hour12: false });

function renderDocs(inner, { collection, data, reloadPage, setActions, ctx }) {
  const ep = data.endpoint;
  // ep has every $ref followed (the run form and tables use it); the edit boxes and the dirty check use rawEp, as written in the file, so Save never writes a shared schema into the endpoint.
  const rawEp = data.raw ?? ep;
  const runner = createRunner({ collection, ep, onExample: () => reloadPage(), onOpen: showPayload });   // the Example tool and the hint follow the new one
  const runKey = `${collection}/${ep.id}/${runner.env}`;
  const runs = runsFor(runKey);
  let editing = false, exDefault = null, E = {}, sel = runs.length ? `run:${runs[runs.length - 1].id}` : null, running = false;

  const jsonBox = (title, value, hint, max = 360, actions) => {
    const holder = el("div", { class: "sec" });
    const ed = createEditor(holder, { doc: value === undefined ? "" : JSON.stringify(value, null, 2), maxHeight: max, status: hint, actions });
    return { node: el("div", { class: "sec" }, el("div", { class: "lbl" }, title), holder), ed };
  };
  const readOnlyJson = (value, max = 320) => jsonViewer(value, { max });

  /** A section: a title row with a Form/Raw switch on the right and a caret to fold it. The body keeps its state while folded. */
  function section(id, title, { extra, draw, strip, noSeg, lead }) {
    const body = el("div", { class: "dsec-b" });
    const host = el("section", { class: "dsec" });
    const caret = el("button", { type: "button", class: "icon dsec-caret", onclick: () => { setSec(id, { open: !secState(id).open }); fold(); } }, icon("chevron"));
    const seg = el("div", { class: "seg", role: "group", "aria-label": `${title} view` });
    const fold = () => {
      const open = (editing && id !== "headers") || secState(id).open;   // HTTP headers are not part of the docs being edited, so they keep their own fold state
      caret.title = `${open ? "Collapse" : "Expand"} ${title}`; caret.setAttribute("aria-label", caret.title); caret.setAttribute("aria-expanded", String(open));
      host.classList.toggle("closed", !open);
      caret.setAttribute("aria-expanded", String(open));
      caret.title = caret.ariaLabel = `${open ? "Collapse" : "Expand"} ${title}`;
    };
    const drawSeg = () => {
      const mode = secState(id).mode;
      const b = (m, ic, label) => el("button", { type: "button", class: "icon", title: label, "aria-label": label, "aria-pressed": String(mode === m), disabled: editing && id !== "info" ? true : null, onclick: () => { setSec(id, { mode: m }); redraw(); } }, icon(ic));
      seg.replaceChildren(b("form", "form", "Form view"), b("raw", "raw", "Raw view (JSON)"));
    };
    const stripNode = strip?.();
    const titleRow = el("div", { class: "dsec-h" }, caret, el("h3", {}, title), stripNode ?? el("span", { class: "grow" }), el("span", { class: "row", style: "gap:6px" }, ...(extra?.() ?? [])), lead?.() ?? null, noSeg ? null : seg);
    const redraw = () => { drawSeg(); const nodes = draw(secState(id).mode); body.replaceChildren(...[].concat(nodes).filter(Boolean)); fold(); sweepEditors(); };
    host.append(titleRow, body);
    redraw();
    return { node: host, redraw, fold, titleRow, extraHost: titleRow.children[3] };
  }

  // ---- Info (the endpoint's own description: summary, tags, status, safety). Not HTTP headers; those have their own Header section. ----
  const infoForm = () => {
    const f = { path: el("input", { class: "mono-input", value: ep.path }), summary: el("input", { value: ep.summary ?? "" }), description: el("textarea", { rows: "3" }), notes: el("textarea", { rows: "3" }) };
    f.description.value = ep.description ?? ""; f.notes.value = ep.notes ?? "";
    const method = selectField(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"], ep.method);
    const status = selectField(["draft", "verified", "deprecated"], ep.status ?? "draft");
    const role = selectField([{ value: "", label: "none (a normal endpoint)" }, "login", "refresh", "logout"], ep.role ?? "");
    // Three states, because "" (no prefix) differs from absent (use the collection's): a login often lives outside the versioned prefix.
    const curFolder = collectionOf(collection)?.endpoints.find((x) => x.id === ep.id)?.folder ?? "";
    const folder = folderPicker(collection, curFolder);
    f.folder = folder;
    const colPrefix = collectionOf(collection)?.base_path ?? "";
    const pmode = selectField([{ value: "inherit", label: `Collection's prefix${colPrefix ? ` (${colPrefix})` : " (none)"}` }, { value: "none", label: "No prefix" }, { value: "custom", label: "Custom prefix" }],
      ep.base_path === undefined ? "inherit" : ep.base_path === "" ? "none" : "custom");
    const pinput = el("input", { class: "mono-input", value: ep.base_path || "", placeholder: "/v2", "aria-label": "Custom path prefix" });
    const syncPrefix = () => { pinput.disabled = pmode.select.value !== "custom"; };
    pmode.select.addEventListener("change", syncPrefix); syncPrefix();
    const safety = selectField([{ value: "", label: "not set" }, "read", "write", "destructive"], ep.safety ?? "");
    const human = el("input", { type: "checkbox" }); human.checked = ep.requires_human !== false;
    let tags = ep.tags ?? [], marks = ep.marks ?? [];
    const markChips = el("div", { class: "row" });
    const drawMarks = () => markChips.replaceChildren(...MARKS.map((m) => el("button", { type: "button", class: "chip", "aria-pressed": String(marks.includes(m)), onclick: () => { marks = marks.includes(m) ? marks.filter((x) => x !== m) : [...marks, m]; drawMarks(); } }, m)));
    drawMarks();
    const field = (lbl, node, hint) => el("label", { class: "field" }, el("span", {}, lbl), node, hint ? el("span", { class: "hint" }, hint) : null);
    const node = el("div", { style: "display:grid;gap:12px" },
      el("div", { class: "row", style: "align-items:flex-start" }, el("div", { style: "width:130px" }, field("Method", method.node)), el("div", { class: "grow" }, field("Path", f.path))),
      el("div", { class: "row", style: "align-items:flex-start" }, el("div", { class: "grow" }, field("Path prefix", pmode.node, "Added between the environment URL and the path.")), el("div", { style: "width:130px;padding-top:19px" }, pinput)),
      field("Folder", folder.node, "Where the endpoint sits in the list. Moving it keeps its id, so flows, runs and logins are not affected."),
      field("Role", role.node, "login: only you can run it, and it feeds the collection's login. Set the profile in the collection file."),
      field("Summary", f.summary), field("Description", f.description),
      el("div", { class: "lbl" }, "Tags"), chipsInput(tags, (v) => { tags = v; }, { placeholder: "Add tag and press Enter" }),
      el("div", { class: "row", style: "align-items:flex-start" }, el("div", { style: "width:180px" }, field("Status", status.node)), el("div", { style: "width:180px" }, field("Declared safety", safety.node, "Only a declared read may run without asking."))),
      el("label", { class: "row" }, human, el("span", {}, "Needs a human to run"), el("span", { class: "hint" }, "Off lets the agent run a declared read without asking, outside production. Only you can change it.")),
      el("div", { class: "lbl" }, "Marks"), markChips, field("Notes", f.notes));
    const collect = () => {
      const out = { method: method.select.value, path: f.path.value.trim(), status: status.select.value, requires_human: human.checked };
      for (const [k, v] of [["summary", f.summary.value.trim()], ["description", f.description.value.trim()], ["notes", f.notes.value.trim()], ["safety", safety.select.value], ["tags", tags], ["marks", marks]]) if (v !== "" && !(Array.isArray(v) && !v.length)) out[k] = v;
      if (role.select.value) out.role = role.select.value;
      if (pmode.select.value === "none") out.base_path = "";
      else if (pmode.select.value === "custom") out.base_path = pinput.value.trim();
      return out;
    };
    return { node, collect, folder, curFolder };
  };
  const infoView = () => {
    const parts = [];
    if (ep.summary) parts.push(el("div", { style: "font-size:calc(14px * var(--fs))" }, ep.summary));
    if (ep.description) parts.push(el("div", { class: "muted", style: "white-space:pre-wrap" }, ep.description));
    if ((ep.tags ?? []).length) parts.push(el("div", { class: "row" }, ...ep.tags.map((t) => el("span", { class: "chip" }, t))));
    if (ep.notes) parts.push(el("div", { class: "muted", style: "white-space:pre-wrap" }, ep.notes));
    if (ep.provenance) parts.push(el("div", { class: "hint" }, `Source: ${ep.provenance.source ?? "unknown"}${ep.provenance.confidence ? " · confidence " + ep.provenance.confidence : ""}`));
    return parts.length ? el("div", { class: "sec" }, ...parts) : el("div", { class: "hint" }, "No summary or notes yet. Use Edit to add some.");
  };
  const infoObj = () => Object.fromEntries(INFO_KEYS.filter((k) => ep[k] !== undefined).map((k) => [k, ep[k]]));
  let iform = null;
  // Summary and description now live in the title tooltip, so this section only exists while editing the docs.
  const infoSec = section("info", "Info", { draw: (mode) => {
    if (mode === "raw") {
      const b = jsonBox("", infoObj(), "Method, path, summary, tags, status, safety and who may run it.", 260);
      b.ed.setReadOnly(!editing); E.header = b.ed; return b.node;
    }
    if (editing) { iform = infoForm(); return iform.node; }
    return infoView();
  } });

  // ---- Header: the HTTP headers sent with a run. Not JSON, so there is no Form/Raw switch. ----
  const headersSec = section("headers", "Header", {
    noSeg: true,
    strip: () => el("div", { class: "chip-strip" }, el("span", { class: "hint" }, "HTTP headers sent with each run, such as the login")),
    draw: () => runner.params(),
  });

  // ---- Payload ----
  const paramRows = [];
  const req = ep.request ?? {};
  for (const [where, obj] of [["path", req.path_params], ["query", req.query], ["header", req.headers]]) {
    for (const [k, v] of Object.entries(obj ?? {})) paramRows.push([k, where, typeof v === "string" ? v : v?.type ?? (v?.enum ? "enum" : ""), v?.enum ? v.enum.join(", ") : ""]);
  }
  const runBtn = el("button", { type: "button", class: "primary", onclick: () => doRun() }, icon("play"), "Run");
  runner.onBlocked = () => syncRun();
  const syncRun = () => { runBtn.classList.toggle("hidden", editing); runBtn.disabled = editing || running || !runner.canRun || !!runner.blocked; runBtn.title = runner.blocked ? runner.blocked : !runner.canRun ? (runner.needsLogin ? "Log in first" : runner.isLogin ? "Set a login profile for this endpoint first (New endpoint: Use it as this collection's login)" : "Set the environment URL first") : (runner.isLogin ? "Log in with these values. The token is kept in your token store." : "Send this request now. You are the approval."); };
  const payloadSec = section("payload", "Payload", {
    strip: () => el("div", { class: "chip-strip" }, runner.notice()),
    extra: () => [runBtn],
    draw: (mode) => {
      if (editing) {
        E.request = jsonBox("Request: path_params, query, headers, body (with JSON Schema)", rawEp.request, "Leave empty for none.");
        // An example is a saved payload, set in Payloads or with Save as. A login endpoint has no payloads, so its stay here.
        if (rawEp.role !== "login") {
          E.examples = null; exDefault = null;
          return [E.request.node, el("div", { class: "hint" }, data.example_payload ? `The example is the saved payload "${data.example_payload.name}". Edit it in Payloads.` : "No example yet. Set one in Payloads, or with Save as in the Payload tools when you are not editing.")];
        }
        // Start from what View shows, so editing never begins with an empty box. An untouched default is not written back (see buildPatch).
        const saved = ep.examples;
        const setEx = (v) => E.examples.ed.set(JSON.stringify(v, null, 2));
        E.examples = jsonBox("Examples", saved ?? [runner.example()], "A list of objects. A single object is wrapped for you.", 240, payloadTools({
          example: () => saved ?? [runner.example()], blank: () => [runner.skeleton(true)],
          last: async () => { const o = await runner.lastPayload(); return o && [o]; },
          set: setEx, say: (m) => E.examples.ed.setStatus(m, "error"), envName: runner.envObj?.name,
        }));
        exDefault = saved === undefined ? JSON.stringify([runner.example()]) : null;
        return [E.request.node, E.examples.node];
      }
      const nodes = [];
      if (mode === "form") {
        // Form and JSON follow each other: click a row to jump to that key in the JSON, and the key under the JSON cursor lights up here.
        // In the JSON, parameters live under path_params and query and the body under "body"; the body table is written relative to body.
        const rows = new Map();
        const jump = (path, what) => { if (path.startsWith("body.") && runner.focusField?.(path.slice(5).split(/[.\[]/)[0])) return; if (!runner.editor?.revealPath(path)) toast(`That ${what} is not in the payload you are editing.`, "fail"); };
        if (paramRows.length) {
          const pt = el("div", { class: "box scroll", style: "padding:0" }, el("table", { class: "t" }, el("thead", {}, el("tr", {}, ...["Name", "In", "Type", "Values"].map((h) => el("th", {}, h)))),
            el("tbody", {}, ...paramRows.map((r) => {
              const key = r[1] === "path" ? `path_params.${r[0]}` : r[1] === "query" ? `query.${r[0]}` : null;
              const tr = el("tr", { class: key ? "sync-row" : null, onclick: key ? () => jump(key, "key") : null }, el("td", { class: "mono" }, r[0]), el("td", {}, r[1]), el("td", { class: "mono" }, r[2]), el("td", { class: "muted" }, r[3]));
              if (key) rows.set(key, tr);
              return tr;
            }))));
          nodes.push(pt);
        }
        if (req.body) {
          const table = schemaTable(req.body.schema, { link: (p) => jump(`body.${p}`, "field") });
          for (const tr of table.querySelectorAll("tr[data-path]")) rows.set(`body.${tr.dataset.path}`, tr);
          nodes.push(table);
        }
        let lit = null;
        runner.onCursor = (path) => {
          let p = path;
          while (p && !rows.has(p)) p = p.includes(".") ? p.slice(0, p.lastIndexOf(".")) : p.replace(/\[\]$/, "") === p ? "" : p.replace(/\[\]$/, "");
          lit?.classList.remove("row-hl"); lit = rows.get(p) ?? null;
          lit?.classList.add("row-hl"); lit?.scrollIntoView({ block: "nearest" });
        };
      }
      nodes.push(runner.body());
      return nodes;
    },
  });
  syncRun();

  // ---- Response ----
  const statuses = Object.keys(ep.responses ?? {});
  // 2xx green, 3xx grey, 4xx red, 5xx orange.
  const kindOf = (n) => (n < 300 ? "ok" : n < 400 ? "muted" : n < 500 ? "fail" : "warn");
  // Chips sit on the title row: newest run first, then the documented status codes. When they do not fit, « » scroll them.
  const strip = el("div", { class: "chip-strip" });
  const scroller = el("div", { class: "chip-scroll" });
  const prevBtn = el("button", { type: "button", class: "icon", title: "Earlier chips", "aria-label": "Scroll chips back", onclick: () => scroller.scrollBy({ left: -scroller.clientWidth * 0.8, behavior: "smooth" }) }, "«");
  const nextBtn = el("button", { type: "button", class: "icon", title: "More chips", "aria-label": "Scroll chips forward", onclick: () => scroller.scrollBy({ left: scroller.clientWidth * 0.8, behavior: "smooth" }) }, "»");
  strip.append(prevBtn, scroller, nextBtn);
  const syncArrows = () => {
    const over = scroller.scrollWidth > scroller.clientWidth + 1;
    prevBtn.classList.toggle("hidden", !over || scroller.scrollLeft < 2);
    nextBtn.classList.toggle("hidden", !over || scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 2);
  };
  scroller.addEventListener("scroll", syncArrows);
  new ResizeObserver(syncArrows).observe(scroller);
  const order = () => [...runs].reverse().map((r) => `run:${r.id}`).concat(statuses);   // display order, left to right
  const drawChips = () => {
    const cur = sel ?? order()[0];
    scroller.replaceChildren(
      ...[...runs].reverse().map((r) => el("span", { class: `chip rchip ${kindOf(r.status)}`, "aria-pressed": String(cur === `run:${r.id}`) },
        el("button", { type: "button", class: "chip-label", "data-tip": `Run at ${timeOf(r.at)}: ${r.status}, ${statusWord(r.status)}. ${r.ms} ms. Click to show its response.`, onclick: () => { sel = `run:${r.id}`; responseSec.redraw(); } }, `${timeOf(r.at)} · ${r.status}`),
        el("button", { type: "button", class: "chip-x", title: "Remove this run", "aria-label": "Remove this run", onclick: () => removeRun(r) }, "×"))),
      ...(runs.length && statuses.length ? [el("span", { class: "chip-sep", "aria-hidden": "true" })] : []),
      ...statuses.map((s) => el("button", { type: "button", class: "chip " + kindOf(Number(s) || 500), "aria-pressed": String(cur === s), "data-tip": `${s}: ${statusWord(Number(s) || 500)}. A documented response; click to see it.`, onclick: () => { sel = s; responseSec.redraw(); } }, s)));
    scroller.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
    requestAnimationFrame(syncArrows);
  };
  /** Removing the shown chip moves to the next one in the row (the one after it, or the one before when it was last). */
  function removeRun(r) {
    const ord = order(), at = ord.indexOf(`run:${r.id}`), wasShown = (sel ?? ord[0]) === `run:${r.id}`;
    dropRun(runKey, r);
    if (wasShown) { const left = order(); sel = left[Math.min(at, left.length - 1)] ?? null; }
    responseSec.redraw();
  }
  // "Clear" in the header empties the held runs; this page was showing some of them.
  const stopClear = onRunsCleared(() => { sel = null; responseSec.redraw(); });
  ctx.destroy.push(stopClear);
  /** Format a response when it arrives: off by default, because the response is otherwise shown exactly as the server sent it. Kept in this browser. */
  let autoFormat = store.get("autoFormatResponse", false) === true;
  const responseSec = section("response", "Response", { strip: () => strip,
    lead: () => el("div", { class: "seg", role: "group", "aria-label": "Response formatting" }, el("button", { type: "button", class: "icon", "aria-pressed": String(autoFormat), title: autoFormat ? "Auto format is on: responses are pretty-printed as they arrive. Click to show them as sent." : "Auto format is off: responses are shown as sent. Click to pretty-print them as they arrive.", "aria-label": "Auto format responses",
      onclick: (e) => { autoFormat = !autoFormat; store.set("autoFormatResponse", autoFormat); e.currentTarget.setAttribute("aria-pressed", String(autoFormat)); e.currentTarget.replaceChildren(icon(autoFormat ? "format" : "formatOff")); responseSec.redraw(); } }, icon(autoFormat ? "format" : "formatOff"))),
    draw: (mode) => {
    if (editing) { E.responses = jsonBox("Responses by status code", rawEp.responses, "Example: { \"200\": { \"description\": \"OK\", \"schema\": { ... } } }"); return E.responses.node; }
    drawChips();
    const content = el("div", { class: "sec" });
    const cur = sel ?? order()[0];
    if (cur?.startsWith("run:")) {
      const r = runs.find((x) => `run:${x.id}` === cur);
      if (r) {
        // The result of this run lives on the editor's bottom edge, right-aligned, next to the link to the Schema tab.
        const sep = () => el("span", { class: "sep" }, "·");
        const extra = [el("span", { class: "st-" + kindOf(r.status), style: "font-weight:600", "data-tip": statusWord(r.status), role: "img", "aria-label": statusWord(r.status) }, String(r.status)), sep(), el("span", {}, r.ms + " ms"),
          ...r.drift.flatMap((x) => [sep(), el("span", { class: "st-warn", "data-tip": "Differs from the declared contract", role: "img", "aria-label": "Differs from the declared contract" }, "drift: " + x)]),
          ...(r.learned ? [sep(), el("span", { style: "color:var(--accent)" }, `schema +${r.learned}`)] : []),
          sep(), el("button", { type: "button", class: "linkish", onclick: () => setTab("schema") }, "Open Schema")];
        const holder = el("div", { class: "sec" });
        // A JSON body gets a real syntax tree (so a value can be watched); text, truncated and file responses stay plain text.
        const watchable = r.body !== null && typeof r.body === "object" && !r.truncated && !r.file && !r.login;   // a login answer is masked and never watched
        const resEd = createEditor(holder, { doc: r.text ?? (typeof r.body === "string" ? r.body : JSON.stringify(r.body)), readOnly: true, json: r.file ? false : "auto", formatCut: !r.file, formatButton: false, actions: r.truncated && r.runId && !r.login && r.size ? fullActions(r) : [], maxHeight: 520, status: r.truncated ? (r.size ? `Showing ${r.shown} of ${r.size} characters. The contract check and the Schema tab used all of it.` : "Response was truncated.") : r.file ? "This response is a file." : r.revealed ? "Your token store lets you see the token. It is not kept in this browser." : "Sensitive values are masked.", statusExtra: extra,
          download: r.file ? { label: "Download", title: `Download ${r.file.filename ?? "the file"} (${r.file.size} bytes)`, run: () => downloadFile(r) } : undefined });
        if (autoFormat && !r.file) resEd.format();   // a cut-off response is formatted as far as it goes; text that is not JSON is left alone
        if (watchable) attachWatchTools(resEd, { root: "response", collection, endpoint: ep.id, env: r.env ?? runner.env });
        content.append(holder);
      }
    } else if (cur && ep.responses?.[cur]) {
      const r = ep.responses[cur];
      if (mode === "raw") content.append(readOnlyJson(r, 360));
      else content.append(...[r.description ? el("div", { class: "muted" }, r.description) : null, r.schema ? schemaTable(r.schema) : null, r.example !== undefined ? el("div", { class: "sec" }, el("div", { class: "lbl" }, "Example"), jsonViewer(r.example)) : null].filter(Boolean));
    } else content.append(el("div", { class: "hint" }, "Nothing documented yet. Run the request from Payload, then promote what the Schema tab learns."));
    return content;
  } });

  infoSec.node.hidden = true;
  inner.append(infoSec.node, headersSec.node, payloadSec.node, responseSec.node);

  /** The whole (masked) response of a cut run, for the person who ran it: copy it, for example to use it as a payload, or save it. Kept in the server's memory only. */
  async function fetchFull(r) {
    const res = await fetch(`/api/ui/run-full?id=${encodeURIComponent(r.runId)}`, { headers: { "x-apistack-token": TOKEN } });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "The whole response is not available");
    return res.text();
  }
  const fullActions = (r) => [
    { icon: "copy", label: "Copy all", title: `Copy the whole response (${r.size} characters)`, run: async () => { try { await navigator.clipboard.writeText(await fetchFull(r)); toast("Whole response copied", "ok"); } catch (e) { toast(e.message, "fail"); } } },
    { icon: "download", label: "Save all", title: "Save the whole response as a file", run: async () => {
      try { const url = URL.createObjectURL(new Blob([await fetchFull(r)], { type: "text/plain" })); const a = el("a", { href: url, download: `response-${r.runId}.txt` }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10_000); }
      catch (e) { toast(e.message, "fail"); } } },
  ];
  async function downloadFile(r) {
    try {
      const res = await fetch(`/api/ui/run-file?id=${encodeURIComponent(r.runId)}`, { headers: { "x-apistack-token": TOKEN } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Download failed");
      const url = URL.createObjectURL(await res.blob());
      const a = el("a", { href: url, download: r.file.filename ?? `response-${r.runId}` }); document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) { toast(e.message, "fail"); }
  }

  async function doRun() {
    if (running) return;
    running = true; syncRun();
    try {
      const rec = await runner.run();
      if (rec) {
        addRun(runKey, rec);
        Watch.refresh();   // the server has just updated the last value of every matching watch
        sel = `run:${rec.id}`;
        setSec("response", { open: true });
        responseSec.redraw(); responseSec.node.scrollIntoView({ block: "nearest" });
      }
    } catch (e) { toast(e.message, "fail"); }
    running = false; syncRun();
  }

  // ---- editing the documentation (pinned Edit / Save / Cancel) ----
  const editBtn = iconButton("edit", "Edit the documentation", startEdit);
  setActions(editBtn);
  const redrawAll = () => { for (const s of [infoSec, headersSec, payloadSec, responseSec]) s.redraw(); syncRun(); };
  const stopGuarding = () => setLeaveCheck(null);
  function startEdit() {
    editing = true; E = {}; infoSec.node.hidden = false;
    setActions(el("button", { type: "button", class: "primary commit", onclick: save }, "Save"), iconButton("x", "Cancel editing", cancel));
    delRow.style.display = "";
    redrawAll();
    // Leaving with unsaved edits asks first: another endpoint or tab here, a reload or a closed window in the browser.
    setLeaveCheck({ dirty: isDirty, ask: () => confirmDiscard(`${collection}/${ep.id}`) });
  }
  /** Names the consequence and what is not touched, as the rules ask; the file goes to .trash so it can be put back by hand. */
  function confirmDelete() {
    confirmRemove({
      title: `Delete ${ep.id}?`, keep: "Keep it", action: "Delete",
      text: `${ep.method} ${ep.path} will be removed from ${collection}. Its file, saved payloads and history move to the .trash folder of your workspace, so they can be restored by hand for 30 days. Run history, learned schemas and logins are not touched.`,
      run: async () => {
        try { await api("/api/ui/endpoint/delete", { collection, id: ep.id, base_hash: data.hash }); stopGuarding(); unpinAll(collection, [ep.id]); toast("Endpoint deleted", "ok"); await reload({ force: true }); }   // reload drops the selection of a deleted endpoint and redraws the page
        catch (e) { toast(e.message, "fail"); }
      },
    });
  }
  function cancel() { editing = false; delRow.style.display = "none"; E = {}; infoSec.node.hidden = true; stopGuarding(); setActions(editBtn); redrawAll(); }
  const problems = el("div", { class: "sec" });
  // Delete sits at the very end of the page, far from Save and Cancel, so one slip of the pointer cannot reach it.
  const delRow = el("div", { class: "sec", style: "display:none" },   // shown only while editing; style, because the .sec rule beats the hidden attribute
    el("div", { style: "display:flex;justify-content:flex-end;padding-top:24px" }, iconButton("trash", "Delete this endpoint", confirmDelete, { class: "icon del" })));
  inner.append(problems, delRow);

  /** Marks each message on the editor it belongs to, so the problem is next to the text that caused it. */
  const show = (list) => {
    const targets = { "/request": E.request, "/examples": E.examples, "/responses": E.responses };
    let first = null; const rest = [];
    for (const m of list) {
      const t = Object.entries(targets).find(([p]) => m.startsWith(p))?.[1];
      if (t) { t.ed.invalid(true); t.ed.setStatus(m, "error"); first ??= t; } else rest.push(m);
    }
    problems.replaceChildren(...rest.map((m) => el("div", { class: "chip fail", style: "height:auto;white-space:normal;border-radius:6px" }, m)));
    (first?.ed.host ?? problems).scrollIntoView({ block: "center", behavior: "smooth" });
    toast(`${list.length} problem(s), nothing was saved: ${list[0]}`, "fail");
  };

  /** What Save would send. `quiet` reads without touching the editors, for the unsaved-changes check. */
  function buildPatch({ quiet = false } = {}) {
    const patch = {}, errs = [];
    if (secState("info").mode === "raw") {
      const src = E.header.value.trim();
      const p = src ? E.header.parsed() : { ok: true, value: {} };
      if (!quiet) E.header.invalid(!p.ok);
      if (!p.ok) errs.push(`Info is not valid JSON: ${p.error}`);
      else if (!p.value || typeof p.value !== "object" || Array.isArray(p.value)) errs.push("Info must be an object.");
      else {
        const stray = Object.keys(p.value).filter((k) => !INFO_KEYS.includes(k));
        if (stray.length) errs.push(`Info cannot hold ${stray.join(", ")}. Those belong to Payload or Response.`);
        else for (const k of INFO_KEYS) { if (k in p.value) patch[k] = p.value[k]; else if (ep[k] !== undefined) patch[k] = null; }
      }
    } else if (iform) {
      const out = iform.collect();
      for (const k of FORM_KEYS) { if (k in out) patch[k] = out[k]; else if (ep[k] !== undefined) patch[k] = null; }
    }
    for (const [key, b, label] of [["request", E.request, "Payload request"], ["examples", E.examples, "Examples"], ["responses", E.responses, "Response"]]) {
      if (!b) continue;
      if (!b.ed.value.trim()) { if (!quiet) b.ed.invalid(false); if (rawEp[key] !== undefined) patch[key] = null; continue; }
      const p = b.ed.parsed(); if (!quiet) b.ed.invalid(!p.ok);
      if (!p.ok) { errs.push(`${label} is not valid JSON: ${p.error}`); if (!quiet) b.ed.setStatus(`Not valid JSON: ${p.error}`, "error"); continue; }
      let v = p.value;
      // One example typed as an object is the natural thing to write; the file wants a list of them.
      if (key === "examples" && v && typeof v === "object" && !Array.isArray(v)) { v = [v]; if (!quiet) b.ed.set(JSON.stringify(v, null, 2)); }
      if (key === "examples" && exDefault !== null && rawEp.examples === undefined && JSON.stringify(v) === exDefault) continue;
      patch[key] = v;
    }
    return { patch, errs };
  }
  const isDirty = () => {
    if (!editing) return false;
    if (iform && secState("info").mode !== "raw" && iform.folder.get() !== iform.curFolder) return true;
    const { patch, errs } = buildPatch({ quiet: true });
    if (errs.length) return true;
    return Object.entries(patch).some(([k, v]) => (v === null ? rawEp[k] !== undefined : JSON.stringify(v) !== JSON.stringify(rawEp[k])));
  };
  const confirmDiscard = (what) => new Promise((resolve) => confirmRemove({
    title: "Discard unsaved changes?", keep: "Keep editing", action: "Discard",
    text: `You edited ${what} and have not saved. Leaving throws those edits away. The saved file is not touched.`,
    run: () => resolve(true), onKeep: () => resolve(false),   // Esc or a press outside counts as "keep editing"
  }));

  async function save() {
    for (const b of [E.request, E.examples, E.responses]) { b?.ed.invalid(false); b?.ed.setStatus(b === E.request ? "Leave empty for none." : b === E.examples ? "A list of objects. A single object is wrapped for you." : "Example: { \"200\": { \"description\": \"OK\", \"schema\": { ... } } }"); }
    problems.replaceChildren();
    const { patch, errs } = buildPatch();
    if (errs.length) return show(errs);
    try {
      // Patch first, so a rejected edit leaves the endpoint where it was. A move changes the path, not the content, so the hash the patch returned still fits it.
      const target = iform && secState("info").mode !== "raw" ? iform.folder.get() : null;
      const moved = target !== null && target !== iform.curFolder;
      if (moved && folderProblem(target)) return show([folderProblem(target)]);   // before anything is written
      const r = await api("/api/ui/endpoint/patch", { collection, id: ep.id, patch, base_hash: data.hash });
      if (r.problems.length) return show(r.problems);
      if (moved) {
        // The edits are saved by now. If the move fails, say so and reload: staying in Edit with the old hash would make the next Save look like a conflict.
        try { await api("/api/ui/endpoint/move", { collection, id: ep.id, folder: target, base_hash: r.hash ?? data.hash }); }
        catch (e) { stopGuarding(); toast(`Saved, but not moved: ${e.message}`, "fail"); await reloadPage(); return; }
      }
      if (!r.changed.length && !moved) { toast("Nothing changed"); cancel(); return; }
      stopGuarding(); toast(moved ? "Endpoint saved and moved" : "Endpoint saved", "ok"); await reloadPage();
    } catch (e) { show([e.message]); }
  }
}
