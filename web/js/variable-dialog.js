import { el } from "./dom.js";
import { openModal } from "./modal.js";
import { selectField } from "./dropdown.js";
import { visibleEnvs } from "./state.js";
import * as V from "./variables.js";

const KINDS = ["text", "number", "boolean", "guid", "random_string", "random_number", "timestamp"];
const DEFAULT_OPTIONS = { guid: { format: "lower" }, random_string: { length: 16, charset: "alnum" }, random_number: { min: 0, max: 1000000 }, timestamp: { format: "iso", offset_seconds: 0 } };

/** A row of toggle chips where exactly one is selected: a coloured border always means selected. */
function choice(options, value, onpick) {
  const wrap = el("div", { class: "var-choice", role: "group" });
  const draw = (v) => wrap.replaceChildren(...options.map((o) => el("button", { type: "button", class: "chip", "aria-pressed": String(v === o.value), title: o.title, onclick: () => { value = o.value; draw(value); onpick(value); } }, o.label)));
  draw(value);
  return wrap;
}
const num = (v, d) => (v === "" || v === null || v === undefined || !Number.isFinite(Number(v)) ? d : Number(v));

/** The generator settings of a dynamic type, in their own popup. `done(options)` gets the chosen settings; Cancel keeps the old ones. */
export function openGenerator(kind, current, done) {
  const o = { ...DEFAULT_OPTIONS[kind], ...(current ?? {}) };
  const err = el("div", { class: "hint var-err hidden", role: "alert" });
  const sample = el("div", { class: "mono var-sample" }, "…");
  let timer = 0;
  const refreshSample = () => { clearTimeout(timer); timer = setTimeout(async () => { try { const r = await V.preview(kind, o); sample.textContent = String(r.value); err.classList.add("hidden"); } catch (e) { sample.textContent = ""; err.textContent = e.message; err.classList.remove("hidden"); } }, 150); };
  const field = (label, input, hint) => el("label", { class: "field" }, el("span", {}, label), input, hint ? el("span", { class: "hint var-hint" }, hint) : null);
  const numInput = (key, ph) => el("input", { class: "mono-input", type: "text", inputmode: "numeric", value: String(o[key] ?? ""), placeholder: ph ?? "", autocomplete: "off", "aria-label": key, oninput: (e) => { o[key] = num(e.target.value, undefined); refreshSample(); } });
  let body;
  if (kind === "guid") body = [field("Format", choice([{ value: "lower", label: "lowercase" }, { value: "upper", label: "UPPERCASE" }, { value: "nodash", label: "no dashes" }], o.format, (v) => { o.format = v; refreshSample(); }), "A random version 4 GUID.")];
  else if (kind === "random_string") body = [field("Length", numInput("length", "16"), "1 to 128 characters."), field("Characters", choice([{ value: "alnum", label: "letters and digits" }, { value: "alpha", label: "letters" }, { value: "digits", label: "digits" }, { value: "hex", label: "hex" }, { value: "lower", label: "lowercase" }], o.charset, (v) => { o.charset = v; refreshSample(); }))];
  else if (kind === "random_number") body = [el("div", { class: "var-two" }, field("From", numInput("min", "0")), field("To (included)", numInput("max", "1000000"))), el("div", { class: "hint var-hint" }, "Whole numbers.")];
  else body = [field("Format", choice([{ value: "iso", label: "ISO 8601" }, { value: "unix", label: "Unix seconds" }, { value: "unix_ms", label: "Unix ms" }], o.format, (v) => { o.format = v; refreshSample(); })), field("Offset from now (seconds)", numInput("offset_seconds", "0"), "Positive is later, negative is earlier: -3600 is an hour ago.")];
  refreshSample();
  openModal({ title: `${V.KIND_LABEL[kind]} generator`, width: 440,
    body: el("div", { class: "var-form" }, ...body, el("div", { class: "field" }, el("span", { class: "lbl" }, "Example"), sample), err),
    actions: ({ close }) => [el("button", { type: "button", onclick: close }, "Cancel"), el("button", { type: "button", class: "primary", onclick: () => { done({ ...o }); close(); } }, "Use these settings")] });
}

/**
 * Add or edit a variable. Choosing a dynamic type opens its generator popup; the main dialog then shows a one-line summary with an Edit button.
 * `variable` null means add. Resolves nothing: the panel redraws from V.onVariables.
 */
export function openVariableDialog({ variable = null, envId } = {}) {
  const v = variable ? { ...variable } : { name: "", scope: "global", env: envId, kind: "text", value: "" };
  let options = v.options ? { ...v.options } : undefined;
  let value = v.value ?? "";
  const err = el("div", { class: "hint var-err hidden", role: "alert" });
  const name = el("input", { class: "mono-input", placeholder: "orderId", value: v.name, autocomplete: "off", spellcheck: "false", "aria-label": "Name", oninput: () => err.classList.add("hidden") });
  const envs = visibleEnvs();
  const scopeBox = el("div");
  const drawScope = () => scopeBox.replaceChildren(choice([{ value: "global", label: "Global", title: "Every environment" }, ...envs.map((e) => ({ value: "env:" + e.id, label: e.name, title: `Only in ${e.name}` }))], v.scope === "env" ? "env:" + v.env : "global", (x) => { if (x === "global") v.scope = "global"; else { v.scope = "env"; v.env = x.slice(4); } }));
  drawScope();
  const valueBox = el("div");
  const genRow = el("div", { class: "var-gen" });
  const drawValue = () => {
    const k = v.kind;
    valueBox.replaceChildren();
    genRow.replaceChildren();
    if (V.isDynamic(k)) {
      genRow.append(el("span", { class: "mono var-gen-text" }, V.describe({ kind: k, options })), el("button", { type: "button", onclick: () => openGenerator(k, options, (o) => { options = o; drawValue(); }) }, "Edit"));
    } else if (k === "boolean") valueBox.append(choice([{ value: true, label: "true" }, { value: false, label: "false" }], value === true ? true : false, (x) => { value = x; }));
    else { const inp = el("input", { class: "mono-input", value: String(value), placeholder: k === "number" ? "1042" : "value", autocomplete: "off", spellcheck: "false", "aria-label": "Value", oninput: (e) => { value = e.target.value; err.classList.add("hidden"); } }); valueBox.append(inp); }
  };
  const kindSel = selectField(KINDS.map((k) => ({ value: k, label: V.KIND_LABEL[k] })), v.kind, (k) => {
    const was = v.kind; v.kind = k;
    if (k === "boolean" && typeof value !== "boolean") value = true;
    if (was === "boolean" && k !== "boolean") value = "";
    if (V.isDynamic(k)) { options = was === k ? options : { ...DEFAULT_OPTIONS[k] }; drawValue(); openGenerator(k, options, (o) => { options = o; drawValue(); }); } else { options = undefined; drawValue(); }
  });
  drawValue();
  const modal = openModal({ title: variable ? "Edit variable" : "New variable", width: 460,
    body: el("div", { class: "var-form" },
      el("label", { class: "field" }, el("span", {}, "Name"), name, el("span", { class: "hint var-hint" }, "A payload value with this name is offered this variable. Letters, digits, _ . - only.")),
      el("div", { class: "field" }, el("span", { class: "lbl" }, "Applies to"), scopeBox),
      el("div", { class: "field" }, el("span", { class: "lbl" }, "Type"), kindSel.node),
      el("div", { class: "field" }, el("span", { class: "lbl" }, "Value"), valueBox, genRow),
      err),
    actions: ({ close }) => [el("button", { type: "button", onclick: close }, "Cancel"), el("button", { type: "button", class: "primary", onclick: async () => {
      const body = { name: name.value.trim(), scope: v.scope, env: v.scope === "env" ? v.env : undefined, kind: v.kind, value: V.isDynamic(v.kind) ? undefined : value, options: V.isDynamic(v.kind) ? options : undefined };
      try { await V.save(body, variable?.id); close(); } catch (e) { err.textContent = e.message; err.classList.remove("hidden"); }
    } }, variable ? "Save" : "Add variable")] });
  setTimeout(() => name.focus(), 0);
  return modal;
}
