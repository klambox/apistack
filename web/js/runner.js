import { openMenu } from "./popmenu.js";
import { findMatch } from "./payload-match.js";
import { mayKeep } from "./keep-secret.js";
import { el, api, toast, icon, debounce, envDot, store } from "./dom.js";
import { createEditor } from "./editor.js";
import { S, collectionOf, colLabel, envOf, reload } from "./state.js";
import { openLogin, profileStatus } from "./auth.js";
import { openModal, confirmRemove } from "./modal.js";
import { attachWatchTools } from "./watch-editor.js";
import { selectField } from "./dropdown.js";
import * as Watch from "./watch.js";
import { classifyPayload, schemaProps, shapeMessage } from "./payloadshape.js";

const CREDENTIAL_HEADER = /^(authorization|cookie|x-api-key|proxy-authorization)$/i;
const countFields = (v) => Object.values(v.parts).reduce((n, p) => n + p.fields.length, 0);

// What the human typed, per endpoint and environment, kept only for this page visit. A refresh starts from the example again.
const drafts = new Map();
// The payload text is also kept in this browser (localStorage), per endpoint and environment, so a refresh, a closed tab or a long trip to
// other endpoints never loses it: it is the last thing the person had in the editor, which after a Run is the last run's payload.
const PAY_KEY = "drafts", PAY_MAX_ENTRIES = 200, PAY_MAX_CHARS = 20_000;
// Until 0.11.6 these drafts were stored as "payloads", the name now taken by the payload store: carried over once.
try { const old = localStorage.getItem("apistack.payloads"); if (old !== null) { if (localStorage.getItem("apistack.drafts") === null) localStorage.setItem("apistack.drafts", old); localStorage.removeItem("apistack.payloads"); } } catch { /* storage blocked */ }
const savedPayload = (key) => { const t = store.get(PAY_KEY, {})[key]?.t; return typeof t === "string" ? t : null; };
const pending = new Map();
function flushPayloads() {
  if (!pending.size) return;
  const all = store.get(PAY_KEY, {});
  for (const [k, t] of pending) { if (t.length <= PAY_MAX_CHARS) all[k] = { t, at: Date.now() }; else delete all[k]; }
  pending.clear();
  const keys = Object.keys(all);
  if (keys.length > PAY_MAX_ENTRIES) for (const k of keys.sort((a, b) => (all[a].at ?? 0) - (all[b].at ?? 0)).slice(0, keys.length - PAY_MAX_ENTRIES)) delete all[k];
  store.set(PAY_KEY, all);
}
const flushSoon = debounce(flushPayloads, 400);
const rememberPayload = (key, text) => { pending.set(key, text); flushSoon(); };
addEventListener("pagehide", flushPayloads);
const draftFor = (key) => { let d = drafts.get(key); if (!d) { d = { hrows: [], text: savedPayload(key) }; drafts.set(key, d); } return d; };

/** The Docs draft's JSON for a request: what loadDraft would write. */
const draftText = ({ request, form }) => { const { headers, body, ...rest } = request; return JSON.stringify(form || body === undefined ? rest : { ...rest, body }, null, 2); };
/** True when API Docs already holds different text for this endpoint and environment. */
export function differsFromDraft(x) {
  const have = drafts.get(`${x.collection}/${x.endpoint}/${x.env}`)?.text ?? savedPayload(`${x.collection}/${x.endpoint}/${x.env}`);
  if (have == null) return false;
  try { return JSON.stringify(JSON.parse(have)) !== JSON.stringify(JSON.parse(draftText(x))); } catch { return true; }
}

/**
 * Puts a saved payload into the Docs tab's draft for an endpoint and environment, the same place typing there goes, so opening Docs
 * shows it ready to run. Secret form fields are filled for this visit but not written to the browser's storage.
 */
export function loadDraft({ collection, endpoint, env, request, form }) {
  const key = `${collection}/${endpoint}/${env}`;
  const d = draftFor(key);
  const { headers, body } = request;
  d.hrows = Object.entries(headers ?? {}).map(([k, v]) => ({ k, v: String(v) }));
  d.text = draftText({ request, form });
  rememberPayload(key, d.text);
  if (form) {
    d.form = Object.fromEntries(Object.entries(body ?? {}).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [k, typeof v === "boolean" ? v : String(v)]));
    rememberPayload(`${key}#form`, JSON.stringify(Object.fromEntries(Object.entries(d.form).filter(([k]) => !/pass|pwd|secret|token|key|pin/i.test(k)))));
  }
  flushPayloads();
}

/**
 * Everything needed to run one endpoint from the Payload section: parameter inputs, the body editor with its
 * Example / Last run / Empty tools, and the send itself. Being the human is the approval; the agent has its own gated path.
 */
/**
 * The Example / Last run / Empty trio, shared by the Payload editor and the Examples editor so they behave and read the same.
 * Each takes a function returning the value to load; `set` puts it in the editor and `say` shows a problem next to the editor
 * (a toast is for short confirmations only, and this is something the user has to act on).
 */
export function payloadTools({ example, last, blank, set, say, envName }) {
  return [
    { icon: "seal", label: "Example", title: "Load the example", run: async () => set(await example()) },
    { icon: "history", label: "Last run", title: "Load the payload from your last run here", run: async () => {
      const o = await last();
      if (!o) return say(`No earlier run of this endpoint in ${envName ?? "this environment"}. Run it once and this will load that payload.`);
      set(o);
    } },
    { icon: "clear", label: "Empty", title: "Start over with only the keys this endpoint takes, nothing filled in", run: async () => set(await blank()) },
  ];
}

export function createRunner({ collection, ep, onExample, onOpen }) {
  const col = collectionOf(collection);
  const envObj = envOf(col);
  const env = envObj?.id;
  const base = envObj?.url ? envObj.url.replace(/\/+$/, "") + (ep.base_path ?? col?.base_path ?? "") : "";
  const req = ep.request ?? {};
  const pathNames = [...ep.path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
  const queryNames = Object.keys(req.query ?? {});
  // A body is sent only when the Payload JSON has a "body" key. The contract decides whether one is offered at the start.
  const hasBody = Boolean(req.body);
  // A form body (multipart or urlencoded) is typed into one input per schema property, not as JSON: the server encodes it. Needs properties to list.
  const formProps = req.body?.schema?.properties && typeof req.body.schema.properties === "object" ? req.body.schema.properties : {};
  const useForm = hasBody && /^(multipart\/form-data|application\/x-www-form-urlencoded)/i.test(req.body.content_type ?? "") && Object.keys(formProps).length > 0;
  const formRequired = new Set(Array.isArray(req.body?.schema?.required) ? req.body.schema.required : []);
  // Secret-looking fields are hidden as they are typed and are never kept in this browser.
  const isSecretField = (name, p) => p?.format === "password" || p?.writeOnly === true || /pass(word|wd)?|secret|token|^pin$/i.test(name);
  const placeholder = (schema, blank) => {
    if (!blank && schema && typeof schema === "object") { if (schema.example !== undefined) return schema.example; if (Array.isArray(schema.enum)) return schema.enum[0]; }
    return (typeof schema === "string" ? schema : schema?.type) === "string" ? "" : null;   // null and "" both mean "not filled in yet"
  };
  /** A body shaped like its schema, nothing filled in: every property is there to be typed over. */
  const fromSchema = (s, depth = 0, blank = false) => {
    if (!s || typeof s !== "object" || depth > 4) return null;
    // Empty (blank) ignores example, default and enum, so it really starts over and differs from Example.
    if (!blank) {
      if (s.example !== undefined) return s.example;
      if (s.default !== undefined) return s.default;
      if (Array.isArray(s.enum)) return s.enum[0];
    }
    const t = Array.isArray(s.type) ? s.type.find((x) => x !== "null") : s.type;
    if (t === "object" || s.properties) return Object.fromEntries(Object.entries(s.properties ?? {}).filter(([, p]) => !p?.readOnly).map(([k, p]) => [k, fromSchema(p, depth + 1, blank)]));
    if (t === "array") return [];
    if (t === "string") return "";
    if (t === "boolean") return false;
    return null;
  };
  /** Just the keys this endpoint takes, with nothing filled in. */
  const skeleton = (blank = false) => {
    const o = {};
    if (pathNames.length) o.path_params = Object.fromEntries(pathNames.map((n) => [n, placeholder(req.path_params?.[n], blank)]));
    if (queryNames.length) o.query = Object.fromEntries(queryNames.map((n) => [n, placeholder(req.query[n], blank)]));
    if (hasBody) o.body = fromSchema(req.body.schema, 0, blank) ?? {};
    return o;
  };
  /** The type the schema declares for a payload path ($.path_params.id, $.body.lines[0].sku), or undefined when it does not say. */
  const schemaTypeOf = (path) => {
    const segs = [...path.matchAll(/\.([A-Za-z0-9_-]+)|\['([^']+)'\]|\[(\d+)\]/g)].map((m) => (m[3] !== undefined ? { i: true } : { k: m[1] ?? m[2] }));
    const root = segs.shift()?.k;
    let s = root === "path_params" ? req.path_params?.[segs.shift()?.k] : root === "query" ? req.query?.[segs.shift()?.k] : root === "body" ? req.body?.schema : undefined;
    for (const g of segs) { if (!s || typeof s !== "object") return undefined; s = g.i ? s.items : s.properties?.[g.k]; }
    const t = typeof s === "string" ? s : Array.isArray(s?.type) ? s.type.find((x) => x !== "null") : s?.type;
    return t === "integer" || t === "number" || t === "string" || t === "boolean" ? t : undefined;
  };
  /** The documented example: a whole-request example if one exists, else the skeleton with the body example in place. */
  const example = () => {
    const ex = (ep.examples ?? []).find((x) => x && typeof x === "object" && ("path_params" in x || "query" in x || "body" in x));
    const o = skeleton();
    if (ex) { for (const k of ["path_params", "query", "body"]) if (ex[k] !== undefined) o[k] = k === "body" ? ex[k] : { ...(o[k] ?? {}), ...ex[k] }; }
    else if (hasBody && req.body.example !== undefined) o.body = req.body.example;
    return o;
  };
  const json = (v) => JSON.stringify(v, null, 2);
  const draftKey = `${collection}/${ep.id}/${env}`;
  const d = draftFor(draftKey);
  const st = profileStatus(col, env);
  const isLogin = ep.role === "login";
  const needsLogin = ep.auth?.none ? false : Boolean(st && st.status !== "logged_in" && st.status !== "no_credential_needed");
  const self = { env, envObj, base, hasBody, isLogin, needsLogin, editor: null, blocked: "", onBlocked: null };
  // Run on a login endpoint logs in: the server sends it with the form values, keeps the token in the token store and shows no response, so a token can never land in run history.
  const loginProfile = isLogin ? col?.profiles?.find((p) => p.login_endpoint === ep.id) : undefined;
  self.loginProfile = loginProfile;
  self.canRun = isLogin ? !!loginProfile && !!base : !needsLogin && !!base;

  /** For the Payload title row: environment, URL as plain text, and the login prompt when one is missing. */
  self.notice = () => el("div", { class: "env-line" },
    envDot(envObj),
    // The words share one baseline among themselves; the dot and the button are centred beside them.
    el("span", { class: "env-text" },
      el("span", { class: "env-name" + (envObj?.production ? " st-fail" : "") }, envObj?.name ?? "?"),
      el("span", { class: "mono ell", title: base ? `${base}${ep.path}` : "" }, base ? `${base}${ep.path}` : `${envObj?.name ?? "This environment"} has no URL yet. Set one in Settings, Environments.`),
      isLogin ? el("span", { class: "hint" }, loginProfile ? "Run logs in; so does Log in above" : "No login profile uses this endpoint yet") : null),
    needsLogin && !isLogin ? el("button", { type: "button", class: "ghost", onclick: () => openLogin(collection, st.profile) }, icon("key"), "Log in") : null);

  // The login adds its own credential header (or query or cookie). Showing it, greyed, tells the human it is handled.
  const apply = st?.profile?.apply;
  const credRow = () => {
    if (ep.auth?.none || !st || st.profile.type === "none") return null;
    const where = apply?.in ?? "header";
    const type = st.profile.type;
    const ok = st.status === "logged_in";
    const masked = st.status === "logged_in" ? "••••••••" : "(log in first)";
    // Shown the way it goes on the wire, with the secret itself hidden: this page never receives the token.
    let name, value;
    if (where === "query") { name = `?${apply?.name ?? "token"}`; value = masked; }
    else if (where === "cookie") { name = "Cookie"; value = `${apply?.name ?? "session"}=${masked}`; }
    else {
      name = apply?.name ?? (type === "api_key" ? "X-API-Key" : "Authorization");
      const prefix = type === "basic" ? "Basic " : apply?.prefix !== undefined ? apply.prefix : type === "api_key" ? "" : "Bearer ";
      value = prefix + masked;
    }
    const valueInput = el("input", { class: "mono-input", value, disabled: true, "aria-label": "Credential value (hidden)" });
    // With the encrypted file or session-only storage the human may look at the token. The system keychain never gives it back.
    let shown = null, timer = null, full = "";
    // A long token is shown as its start and end, so the row stays one line. Copy always takes the whole value.
    // The whole box is used first; only what does not fit is cut out of the middle.
    const measure = document.createElement("canvas").getContext("2d");
    const fit = (text) => {
      const cs = getComputedStyle(valueInput);
      measure.font = cs.font;
      const room = valueInput.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const ch = measure.measureText("0").width || 8;
      const max = Math.floor(room / ch);
      if (room <= 0 || text.length <= max) return text;
      const keep = Math.max(8, max - 1), head = Math.ceil(keep * 0.65);
      return `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`;
    };
    new ResizeObserver(() => { if (shown !== null) valueInput.value = fit(full); }).observe(valueInput);   // re-fit when the box is resized
    const copyBtn = el("button", { type: "button", class: "icon cred-copy hidden", title: "Copy the whole value", "aria-label": "Copy the whole value", onclick: async () => {
      try { await navigator.clipboard.writeText(full); toast("Copied", "ok"); return; } catch { /* fall back below */ }
      // Some embedded windows refuse the clipboard API but still allow the older copy command.
      const t = el("textarea", { style: "position:fixed;opacity:0" }); t.value = full; document.body.append(t); t.select();
      const done = document.execCommand("copy"); t.remove();
      toast(done ? "Copied" : "Copy was blocked in this window.", done ? "ok" : "fail");
    } }, icon("copy"));
    const eye = S.storage?.can_reveal && ok ? el("button", { type: "button", class: "icon", title: "Show the token", "aria-label": "Show the token", "aria-pressed": "false", onclick: async () => {
      const hide = () => { clearTimeout(timer); shown = null; full = ""; copyBtn.classList.add("hidden"); valueInput.value = value; eye.title = eye.ariaLabel = "Show the token"; eye.setAttribute("aria-pressed", "false"); eye.replaceChildren(icon("eye")); };
      if (shown !== null) return hide();
      try {
        const r = await api("/api/ui/token/reveal", { collection, profile: st.profile.name, env });
        const compose = (t) => where === "query" ? t : where === "cookie" ? `${apply?.name ?? "session"}=${t}` : value.replace(masked, t);
        shown = r.value; full = compose(shown); valueInput.value = fit(full); copyBtn.classList.remove("hidden");
        eye.title = eye.ariaLabel = "Hide the token"; eye.setAttribute("aria-pressed", "true"); eye.replaceChildren(icon("eyeoff"));
        timer = setTimeout(hide, 30_000);   // do not leave a token on screen
      } catch (e) { toast(e.message, "fail"); }
    } }, icon("eye")) : null;
    return el("div", { class: "row nowrap cred-row hdr-row" },
      el("input", { class: "mono-input hdr-name", value: name, disabled: true, "aria-label": "Credential name" }),
      el("div", { class: "cred-val" }, valueInput, copyBtn), eye,
      el("span", { class: "hint cred-hint", title: "An HTTP header, not part of the JSON body. The tool adds the real value when you run; it stays in your keychain and never reaches this page or the agent." }, icon("key"), "added when you run"));
  };

  /** The login header and any extra HTTP headers. Credential headers are refused here and on the server. */
  self.params = () => {
    const hdr = el("div", { class: "sec" });
    const draw = () => hdr.replaceChildren(...[
      credRow(),
      ...d.hrows.map((h, i) => el("div", { class: "row nowrap hdr-row" },
        el("input", { class: "mono-input hdr-name", placeholder: "Idempotency-Key", value: h.k, "aria-label": "Header name", oninput: (e) => { h.k = e.target.value; e.target.classList.toggle("invalid", CREDENTIAL_HEADER.test(h.k)); check(); } }),
        el("input", { class: "mono-input", placeholder: "value", value: h.v, "aria-label": "Header value", oninput: (e) => { h.v = e.target.value; check(); } }),
        el("button", { type: "button", class: "icon", title: "Remove header", "aria-label": "Remove header", onclick: () => { d.hrows.splice(i, 1); draw(); check(); } }, icon("x")))),
      d.hrows.some((h) => CREDENTIAL_HEADER.test(h.k)) ? el("div", { class: "hint" }, "Authorization, Cookie and API-key headers come from the login, not from a request.") : null,
      el("div", { class: "row" }, el("button", { type: "button", class: "ghost", title: "Add an extra HTTP header to send with this request only, for example Idempotency-Key. Login headers are added for you.", onclick: () => { d.hrows.push({ k: "", v: "" }); draw(); } }, icon("plus"), "HTTP header"))].filter(Boolean));
    draw();
    return hdr;
  };

  /** With a form body the JSON document holds only path_params and query; the body lives in the form. */
  const docOf = (v) => { if (!useForm || !v || typeof v !== "object") return v; const { body, ...rest } = v; return rest; };
  const setPayload = (v) => {
    if (useForm && v?.body && typeof v.body === "object") fillForm(v.body);
    d.text = json(docOf(v)); self.editor?.set(d.text); rememberPayload(draftKey, d.text);
  };
  self.useForm = useForm;
  const shapeCtx = { hasBody, useForm, method: ep.method, bodyProps: schemaProps(req.body?.schema), formNames: Object.keys(formProps) };
  /** Why Run cannot send the Payload right now ("" when it can). The page greys Run out with this as its tooltip. */
  const setBlocked = (m) => { if (m !== self.blocked) { self.blocked = m; self.onBlocked?.(); } };
  const ask = (title, text, yes) => new Promise((resolve) => openModal({
    title, body: el("p", {}, text), onClose: () => resolve(false),
    actions: ({ close }) => [el("button", { type: "button", onclick: close }, "Cancel"), el("button", { type: "button", class: "primary", onclick: () => { resolve(true); close(); } }, yes)],
  }));
  const parse = (t) => { try { const v = JSON.parse(t); return v && typeof v === "object" && !Array.isArray(v) ? { ok: true, value: v } : { ok: false, error: "the payload must be an object" }; } catch (e) { return { ok: false, error: e.message }; } };
  /** Says what is wrong with the text of a payload editor, in its status line. The Payloads tab asks the same of its own editor. */
  const judge = async (e) => {
    const p = parse(e.value); e.invalid(!p.ok);
    if (!p.ok) { e.setStatus("Not valid JSON: " + p.error); return; }
    // A body pasted without its "body" key used to go out as a request with no body. Say so before Run, and keep Run from sending what cannot be sent.
    const shape = classifyPayload(p.value, shapeCtx);
    setBlocked(shape.kind === "block" ? shapeMessage(shape, shapeCtx) : "");
    if (shape.kind === "block") { e.invalid(true); e.setStatus(shapeMessage(shape, shapeCtx), "error"); return; }
    if (shape.kind === "wrap") { e.setStatus(shapeMessage(shape, shapeCtx)); return; }
    if (useForm) { e.setStatus(""); return; }
    if (!("body" in p.value)) { e.setStatus(hasBody ? 'No "body" key, so no body is sent.' : "This endpoint documents no body, so none is sent. Add a \"body\" key to send one."); return; }
    try {
      const r = await api("/api/ui/validate", { collection, id: ep.id, part: "request", value: p.value.body });
      e.setStatus(r.source === "none" ? "Valid JSON. No schema to check the body against yet." : r.problems.length ? `${r.problems.length} problem(s) in the body against the ${r.source} schema: ${r.problems.slice(0, 3).join("; ")}` : `Body is valid against the ${r.source} schema.`);
    } catch { e.setStatus(""); }
  };
  self.judge = judge;
  self.typeOf = schemaTypeOf;
  const check = debounce(() => { if (self.editor) judge(self.editor); mark(); }, 350);

  // ---- which kept request this is ----
  const formContent = /^(multipart\/form-data|application\/x-www-form-urlencoded)/i.test(req.body?.content_type ?? "");   // the server's rule
  let kept = null, match = null, saveButtons = [];
  const tag = el("button", { type: "button", class: "ed-match mono hidden", onclick: () => match && onOpen?.(collection, ep.id, match.id) });
  /** The request Run would send, without asking or saying anything; null while it cannot be sent as written. */
  function onScreen() {
    const p = parse(self.editor ? self.editor.value : json(docOf(example())));
    if (!p.ok || classifyPayload(p.value, shapeCtx).kind === "block" || classifyPayload(p.value, shapeCtx).kind === "wrap") return null;
    const headers = {};
    for (const h of d.hrows) if (h.k.trim()) headers[h.k.trim()] = h.v;
    let body = p.value.body;
    if (useForm) body = Object.fromEntries(Object.keys(formProps).map((n) => [n, formInputs.get(n)?.get()]).filter(([, v]) => v !== undefined && v !== ""));
    return { path_params: p.value.path_params ?? {}, query: p.value.query ?? {}, headers, ...(body === undefined ? {} : { body }) };
  }
  /** Writes the name of the kept request under the editor, and turns Save as off when this already is the example. */
  function mark() {
    if (isLogin) return;
    match = findMatch(kept, onScreen(), formContent);
    const name = match?.number ? `${match.type} #${match.number}` : "";
    tag.textContent = name; tag.classList.toggle("hidden", !name);
    if (name) tag.title = tag.ariaLabel = `Open ${name} in Payloads`;
    for (const b of saveButtons) {
      const done = match?.type === "example";
      b.disabled = done;
      b.title = done ? `Already the example, #${match.number}` : "Save this request as a payload, without sending it";
      b.setAttribute("aria-label", b.title);
    }
  }
  /** Read once when the editor is drawn, and again after what can change it: Save as, coming back to the window. */
  async function readKept() {
    if (isLogin) return;
    kept = await api(`/api/ui/payload/marks?collection=${encodeURIComponent(collection)}&endpoint=${encodeURIComponent(ep.id)}`).catch(() => null);
    mark();
  }

  self.example = example;
  self.skeleton = skeleton;
  /** The input of the newest run of this endpoint in this environment, shaped like the payload document; null if there is none. */
  self.lastPayload = async () => {
    const last = await api(`/api/ui/last-run?collection=${encodeURIComponent(collection)}&id=${encodeURIComponent(ep.id)}&env=${encodeURIComponent(env)}`).catch(() => null);
    const i = last?.input;
    if (!i) return null;
    const o = {};
    for (const k of ["path_params", "query"]) if (i[k] && Object.keys(i[k]).length) o[k] = i[k];
    if (i.body !== undefined) o.body = i.body;
    return o;
  };

  /** A reason the request was not sent: shown beside the payload (where the fix is) and as a toast in case that editor is out of view. */
  const problem = (m) => { self.editor?.setStatus(m, "error"); setTimeout(check, 6000); toast(m, "fail"); return null; };

  // ---- form body: one input per schema property ----
  const formKey = draftKey + "#form";
  const formState = () => (d.form ??= (() => { try { const t = savedPayload(formKey); return t ? JSON.parse(t) : {}; } catch { return {}; } })());
  const formInputs = new Map();   // name -> { get, set }
  const rememberForm = () => {
    const keep = {};
    for (const [k, v] of Object.entries(formState())) if (!isSecretField(k, formProps[k])) keep[k] = v;
    rememberPayload(formKey, JSON.stringify(keep));
  };
  function fillForm(body) {
    for (const [k, v] of Object.entries(body)) {
      if (!formInputs.has(k) || v === null || v === undefined || v === "[redacted]") continue;   // a redacted value in "Last run" is not a value
      formState()[k] = typeof v === "boolean" ? v : String(v);
      formInputs.get(k).set(formState()[k]);
    }
    rememberForm();
  }
  const formStatus = el("div", { class: "hint", role: "status", "aria-live": "polite", style: "min-height:16px" });
  const formBox = () => {
    const st = formState();
    const rows = Object.entries(formProps).map(([name, raw]) => {
      const p = raw && typeof raw === "object" ? raw : {};
      const type = Array.isArray(p.type) ? p.type.find((x) => x !== "null") : p.type;
      const secret = isSecretField(name, p);
      const id = "f-" + Math.random().toString(36).slice(2, 8);
      let input, api_;
      const save = (v) => { st[name] = v; rememberForm(); formStatus.textContent = ""; check(); };
      if (Array.isArray(p.enum)) {
        const { select, node } = selectField(["", ...p.enum.map(String)].map((v) => ({ value: v, label: v === "" ? "(not set)" : v })), st[name] ?? "", save);
        input = node; api_ = { get: () => select.value, set: (v) => { select.value = v; select.syncDropdown?.(); }, el: node.querySelector("button") };
      } else if (type === "boolean") {
        const cb = el("input", { type: "checkbox", id, onchange: () => save(cb.checked) });
        cb.checked = st[name] === true;
        input = el("div", { class: "fb-check" }, cb); api_ = { get: () => (name in st ? st[name] === true : undefined), set: (v) => { cb.checked = v === true; }, el: cb };
      } else {
        const t = el("input", { id, type: secret ? "password" : "text", class: secret ? "" : "mono-input", autocomplete: secret ? "new-password" : "off", spellcheck: "false",
          inputmode: type === "integer" || type === "number" ? "decimal" : null, placeholder: p.example !== undefined ? String(p.example) : "", value: typeof st[name] === "string" ? st[name] : "",
          oninput: () => save(t.value) });
        input = t; api_ = { get: () => t.value, set: (v) => { t.value = String(v); }, el: t };
      }
      formInputs.set(name, api_);
      return el("div", { class: "fb-row" },
        el("label", { for: id, class: "fb-label" }, el("span", { class: "fb-name" }, name, formRequired.has(name) ? el("span", { class: "fb-req" }, "required") : null),
          el("span", { class: "fb-type mono" }, type ?? "string", p.format ? ` · ${p.format}` : "")),
        input);
    });
    return el("div", { class: "fbody box", role: "group", "aria-label": `Request body, ${req.body.content_type}` },
      el("div", { class: "fb-head" }, el("span", { class: "lbl" }, "Body"), el("span", { class: "hint mono" }, req.body.content_type.split(";")[0]),
        // With no JSON box there is no toolbar to hold it.
        self.editor || isLogin ? null : el("button", { type: "button", class: "ghost fb-save", title: "Save this request as a payload, without sending it", "aria-haspopup": "menu", "aria-expanded": "false", onclick: (e) => saveMenu(e.currentTarget) }, icon("saveAs"), "Save as")),
      ...rows, formStatus);
  };
  /** Focuses the form input of a body field (a click on its row in the schema table). Returns false when the field has no input. */
  self.focusField = (name) => { const e = formInputs.get(name)?.el; if (!e) return false; e.scrollIntoView({ block: "nearest" }); e.focus(); return true; };
  /** The body object to send: filled fields only, in schema order. Returns null (after saying why) when a required one is empty. */
  const formValue = (partial = false) => {
    const out = {};
    for (const name of Object.keys(formProps)) {
      const v = formInputs.get(name)?.get();
      if (v === undefined || v === "") { if (formRequired.has(name) && !partial) { formStatus.textContent = `Fill in ${name}.`; formStatus.classList.add("st-fail"); toast(`Fill in ${name}.`, "fail"); return null; } continue; }
      out[name] = v;
    }
    formStatus.classList.remove("st-fail");
    return out;
  };

  /** One JSON document for everything except headers: path_params, query and body. Example, Last run and Empty are tools in the editor. */
  self.body = () => {
    const holder = el("div", { class: "sec" });
    // A form body with no path or query parameters leaves nothing for the JSON editor to hold, so it is not shown.
    if (!useForm || pathNames.length || queryNames.length) {
      self.editor = createEditor(holder, {
        doc: d.text ?? json(docOf(example())),
        onChange: (v) => { d.text = v; rememberPayload(draftKey, v); check(); }, maxHeight: 460, onCursor: (p) => self.onCursor?.(p),
        actions: [...payloadTools({
          example, blank: () => skeleton(true), last: () => self.lastPayload(), set: setPayload,
          say: (m) => { self.editor.setStatus(m, "error"); setTimeout(check, 4000); }, envName: envObj?.name,
        }), ...(isLogin ? [] : [{ icon: "saveAs", label: "Save as", title: "Save this request as a payload, without sending it", keepFocus: true, popup: true, run: (_, button) => saveMenu(button) }])],
        statusExtra: isLogin ? undefined : tag,
      });
      saveButtons = [...holder.querySelectorAll('.ed-btn[aria-label^="Save this request"]')];
      check();
      // Watch tools: the eye and suggestions over the text, and this editor becomes the place "Use" puts a watched value.
      attachWatchTools(self.editor, { root: "request", collection, endpoint: ep.id, env, suggest: true });
      self.editor.onCleanup(Watch.setTarget({ collection, endpoint: ep.id, env, editor: self.editor, typeOf: schemaTypeOf }));
    }
    if (useForm) holder.append(formBox());
    if (!self.editor) {   // no JSON box: the name has a line of its own under the form, and Save as sits in its head
      saveButtons = [...holder.querySelectorAll(".fb-save")];
      holder.append(el("div", { class: "row ed-match-row" }, tag));
    }
    const back = () => { if (holder.isConnected) readKept(); else removeEventListener("focus", back); };
    addEventListener("focus", back);
    readKept();
    return holder;
  };

  /** A destructive endpoint or any production call needs a sentence that names the consequence. */
  function confirmSend() {
    const production = envObj?.production === true;
    if (!production && ep.safety !== "destructive") return Promise.resolve(true);
    return new Promise((resolve) => confirmRemove({
      title: production ? "Send to production?" : "Send a destructive request?", keep: "Cancel", action: `Send ${ep.method}`,
      text: `Send ${ep.method} ${ep.path} to ${envObj?.name}? ${production ? "This changes real data." : "It may delete or overwrite data."} Your documentation and credentials are not touched.`,
      run: () => resolve(true), onKeep: () => resolve(false),   // Esc and an overlay press count as Cancel
    }));
  }

  /** Returns a run record, or null when the human cancelled or something was missing. */
  /** Run on a login endpoint: log in with what is typed in the body, then forget it. */
  async function loginNow() {
    if (!(await confirmSend())) return null;
    let fields;
    if (useForm) { fields = formValue(); if (fields === null) return null; }
    else { const p = parse(self.editor ? self.editor.value : "{}"); if (!p.ok || !p.value.body || typeof p.value.body !== "object") return problem("Put the login fields under body."); fields = p.value.body; }
    const r = await api("/api/ui/login", { collection, profile: loginProfile.name, env, fields });
    // Typed credentials never stay on the page or in this browser, whatever the outcome.
    for (const [name, p] of Object.entries(formProps)) if (isSecretField(name, p)) { delete formState()[name]; formInputs.get(name)?.set(""); }
    // The server sends back the answer with the token masked by value. It goes to the Response panel like any run, but is never stored on the server.
    const rec = r.response ? { at: new Date(), status: r.response.status, ms: r.response.ms, drift: [], body: r.response.body, truncated: r.response.truncated, learned: 0, login: true, ...(r.response.revealed ? { revealed: true, volatile: true } : {}) } : null;
    if (!r.ok) { formStatus.textContent = r.message; formStatus.classList.add("st-fail"); toast(r.message, "fail"); return rec; }
    formStatus.classList.remove("st-fail"); formStatus.textContent = r.response?.revealed ? "Logged in. The token is kept in your token store; the response below shows it because that store allows it." : "Logged in. The token is kept in your token store and is not shown here.";
    toast(`Logged in to ${colLabel(collection)} (${envObj?.name})`, "ok");
    await reload({ force: true });
    return rec;
  }
  /**
   * The request as Run would send it: the JSON, the header rows and, for a form, its inputs. Save as uses the same, so what is saved
   * and what a run records are one content. A request being saved may still have blanks; one being sent may not.
   */
  async function compose(saving) {
    let text = self.editor ? self.editor.value : json(docOf(example()));
    const p = parse(text);
    if (!p.ok) return problem(`The payload is not valid JSON: ${p.error}`);
    let payload = p.value;
    // Decide what to do with a payload that is not a { path_params, query, body } document before anything is sent, and never change the text without a yes.
    const shape = classifyPayload(payload, shapeCtx);
    if (shape.kind === "block") return problem(shapeMessage(shape, shapeCtx));
    if (shape.kind === "wrap") {
      const fields = Object.fromEntries(Object.entries(payload));
      const verb = saving ? "Save" : "Send";
      const yes = await ask(useForm ? `${verb} these as the form?` : `${verb} this as the body?`, `${Object.keys(fields).join(", ")} ${Object.keys(fields).length === 1 ? "is a field" : "are fields"} of this endpoint's ${useForm ? "form" : "body"}, but the Payload has no "body" key, so on its own nothing would be sent. ${useForm ? `Fill the form with these values and ${verb.toLowerCase()}?` : `Wrap them in "body" and ${verb.toLowerCase()}? The Payload text is rewritten to show it.`}`, `Yes, ${verb.toLowerCase()}`);
      if (!yes) return null;
      if (useForm) { fillForm(fields); payload = {}; }
      else payload = { body: fields };
      self.editor?.set(json(payload));
      text = json(payload);
    } else if (!saving && shape.kind === "nobody" && !(await ask("Send without a body?", `${ep.method} ${ep.path} documents a request body, but the Payload has no "body" key. Send it with no body?`, "Send without body"))) return null;
    if (!saving) for (const n of pathNames) { const v = payload.path_params?.[n]; if (v === undefined || v === null || v === "") { return problem(`Fill in path_params.${n}.`); } }
    const headers = {};
    for (const h of d.hrows) if (h.k.trim()) { if (CREDENTIAL_HEADER.test(h.k)) { toast("Credential headers come from the login.", "fail"); return null; } headers[h.k.trim()] = h.v; }
    const input = { path_params: { ...(payload.path_params ?? {}) }, query: Object.fromEntries(Object.entries(payload.query ?? {}).filter(([, v]) => v !== "" && v !== undefined && v !== null)), headers };
    if (useForm) { const b = formValue(saving); if (b === null) return null; input.body = b; }
    else if ("body" in payload) input.body = payload.body;   // no "body" key means no body is sent
    return { input, text };
  }
  /** Keeps the request on screen as a payload, without sending it. It is always a new one: a saved payload is edited in Payloads. */
  async function keep(asExample) {
    const made = await compose(true);
    if (!made) return;
    const request = Object.fromEntries(Object.entries(made.input).filter(([k, v]) => k === "body" || Object.keys(v ?? {}).length));
    const at = { collection, endpoint: ep.id };
    try {
      const { saved, example: current } = await api("/api/ui/payload/match", { ...at, request });
      if (saved && !asExample) return toast(`Already saved as #${saved.number}`);
      if (saved && current?.id === saved.id) return toast(`#${saved.number} is already the example`);
      if (asExample && current && !(await ask("Replace the example?", `#${current.number} is the example now. It stays in Payloads and loses the mark; the docs and your AI show this one instead.`, "Replace"))) return;
      let target = saved;
      if (!target) {
        if (!(await mayKeep(request, (k) => isSecretField(k, formProps[k])))) return;
        target = await api("/api/ui/payload/save", { ...at, request });
      }
      if (asExample) await api("/api/ui/payload/example", { ...at, id: target.id });
      await reload({ force: true });
      await readKept();
      toast(asExample ? `${saved ? "" : "Saved as "}#${target.number}, the example` : `Saved as #${target.number}`, "ok");
      if (asExample) await onExample?.();
    } catch (e) { toast(e.message, "fail"); }
  }
  const saveMenu = (button) => {
    mark();   // what was typed a moment ago counts
    if (button.disabled) return;
    const saved = match?.type === "user defined" ? `Already saved as #${match.number}` : null;
    openMenu(button, [
      { label: "User defined payload", icon: "person", run: () => keep(false), disabled: !!saved, title: saved },
      { label: "Example", icon: "seal", run: () => keep(true) },
    ]);
  };
  self.run = async () => {
    if (isLogin) return loginNow();
    if (!(await confirmSend())) return null;
    const made = await compose(false);
    if (!made) return null;
    const { input, text } = made;
    const obs = () => api(`/api/ui/observed?collection=${encodeURIComponent(collection)}&id=${encodeURIComponent(ep.id)}`);
    let before = 0;
    try { before = countFields(await obs()); } catch { /* none yet */ }
    const r = await api("/api/ui/run", { collection, endpoint: ep.id, env, input });
    const after = countFields(await obs().catch(() => ({ parts: {} })));
    rememberPayload(draftKey, text); flushPayloads();
    await reload();
    return { at: new Date(), status: r.status, ms: r.ms, drift: r.drift, body: r.body, text: r.text, truncated: r.truncated, size: r.size, shown: r.shown, learned: Math.max(0, after - before), file: r.file, runId: r.id };
  };
  return self;
}
