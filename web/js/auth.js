import { el, api, toast, icon, envDot, dot } from "./dom.js";
import { openModal, confirmRemove, checkRow } from "./modal.js";
import { S, collectionOf, colLabel, reload, refreshAll, select, envOf, visibleEnvs, chooseEnv } from "./state.js";
import { selectField } from "./dropdown.js";

const label = { logged_in: "token ok", not_logged_in: "logged out", expired: "expired", no_credential_needed: "no login needed" };
export const statusKind = (s) => (s === "logged_in" || s === "no_credential_needed" ? "ok" : "warn");

/** Status of a collection's default profile in an environment. */
export function profileStatus(col, envId) {
  const p = col?.profiles[0];
  return p ? { profile: p, status: p.status[envId] ?? "not_logged_in" } : undefined;
}

/** Login for one collection in one environment. Credentials are typed here, sent once and never shown again. */
export async function openLogin(colName, profile, opts = {}) {
  const col = collectionOf(colName);
  const p = profile ?? col.profiles[0];
  if (!p) return toast("This collection has no auth profile. Add one in collection.yaml.", "fail");
  if (p.from) {
    const owner = p.from.split("/")[0];
    return openModal({ title: "Login is shared", body: el("p", {}, `${colLabel(colName)} uses the login of ${p.from}. Log in there and this collection follows.`),
      actions: ({ close }) => [el("button", { type: "button", onclick: close }, "Close"), el("button", { type: "button", class: "primary", onclick: () => { close(); const c = collectionOf(owner); if (c?.endpoints[0]) select(owner, c.endpoints[0].id); openLogin(owner); } }, `Open ${owner}`)] });
  }
  const fields = (await api(`/api/ui/login-fields?collection=${encodeURIComponent(colName)}&profile=${encodeURIComponent(p.name)}`));
  let inputs = {};
  const rowsHost = el("div", { style: "display:grid;gap:12px" });
  // A login endpoint can also be bypassed: log in some other way, then paste the token it gave you.
  let paste = p.type !== "login_endpoint" || opts.paste === true;
  const isLoginEndpoint = p.type === "login_endpoint";
  const drawRows = () => {
    inputs = {};
    const rows = [];
    if (!paste) {
      for (const f of fields.fields) {
        inputs[f] = el("input", { type: /pass|secret/i.test(f) ? "password" : "text", autocomplete: "off", placeholder: f });
        rows.push(el("label", { class: "field" }, el("span", {}, f), inputs[f]));
      }
    } else {
      const label = p.type === "basic" ? "user:password" : isLoginEndpoint ? "token" : "secret";
      inputs.value = el("input", { type: "password", autocomplete: "off", placeholder: label });
      rows.push(el("label", { class: "field" }, el("span", {}, label), inputs.value));
      if (isLoginEndpoint) {
        inputs.minutes = el("input", { type: "number", min: "1", placeholder: "Optional. A JWT's own expiry is used when it has one", autocomplete: "off" });
        rows.push(el("label", { class: "field" }, el("span", {}, "Expires in (minutes)"), inputs.minutes));
      }
    }
    if (isLoginEndpoint) rows.push(el("button", { type: "button", class: "ghost", style: "justify-self:start", onclick: () => { paste = !paste; drawRows(); } }, paste ? "Use the login form instead" : "Paste a token instead"));
    rowsHost.replaceChildren(...rows);
  };
  drawRows();
  // Logging in for a hidden environment stays possible if it is the one this collection points at.
  const current = (opts.env && S.envs.find((e) => e.id === opts.env)) || envOf(col);
  const choices = visibleEnvs().some((e) => e.id === current?.id) ? visibleEnvs() : [current, ...visibleEnvs()];
  // Who else this login covers depends on the environment, so it follows the choice.
  // Its room is kept when any environment is shared, so switching environment does not resize the dialog.
  const also = el("div", { class: "hint" + (Object.keys(p.shared_with ?? {}).length ? "" : " hidden") });
  const drawShared = (id) => {
    const names = p.shared_with?.[id] ?? [];
    also.textContent = names.length ? `Shared login: this also covers ${names.map(colLabel).join(", ")}.` : "";
    also.style.visibility = names.length ? "" : "hidden";
  };
  const envSel = selectField(choices.map((e) => ({ value: e.id, label: e.name + (e.production ? " (production)" : "") })), current?.id, drawShared);
  drawShared(current?.id);
  const note = el("div", { class: "hint" }, "Kept in your system keychain, never shown again. The AI agent only ever sees whether you are logged in.");
  const err = el("div", { class: "chip fail hidden" });
  openModal({
    title: opts.paste ? `Paste a token for ${colLabel(colName)}` : `Log in to ${colLabel(colName)}`, body: [el("label", { class: "field" }, el("span", {}, "Environment"), envSel.node), rowsHost, also, note, err],
    actions: ({ close }) => [
      el("button", { type: "button", onclick: close }, "Cancel"),
      el("button", { type: "button", class: "primary", onclick: async (ev) => {
        const env = envSel.select.value;
        const vals = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value]));
        Object.values(inputs).forEach((i) => { i.value = ""; });
        ev.target.disabled = true;
        try {
          if (paste) {
            const minutes = vals.minutes ? Number(vals.minutes) : undefined;
            await api("/api/ui/secret", { collection: colName, profile: p.name, env, value: vals.value, ...(minutes ? { expires_in_minutes: minutes } : {}) });
          } else if (isLoginEndpoint) {
            const r = await api("/api/ui/login", { collection: colName, profile: p.name, env, fields: vals });
            if (!r.ok) { err.textContent = r.message; err.classList.remove("hidden"); ev.target.disabled = false; return; }
          }
          close(); toast(`${opts.paste ? "Token saved for" : "Logged in to"} ${colLabel(colName)} (${choices.find((e) => e.id === env)?.name ?? env})`, "ok");
          if (env !== current?.id && visibleEnvs().some((e) => e.id === env)) await chooseEnv(colName, env);
          await reload({ force: true }); refreshAll(); opts.onDone?.();
        } catch (e) { err.textContent = e.message; err.classList.remove("hidden"); ev.target.disabled = false; }
      } }, opts.paste ? "Save token" : "Log in")],
  });
  // Straight to the first credential, so it is type, type, Enter. The environment is already the right one most of the time.
  Object.values(inputs)[0]?.focus();
}

export function logout(colName, profile, env, done) {
  const run = async () => {
    try { await api("/api/ui/logout", { collection: colName, profile: profile.name, env }); toast("Logged out", "ok"); await reload({ force: true }); refreshAll(); done?.(); } catch (e) { toast(e.message, "fail"); }
  };
  const names = profile.shared_with?.[env] ?? [];
  if (!names.length) return run();
  confirmRemove({ title: "Log out of a shared login?", action: "Log out", keep: "Stay logged in", run,
    text: `This logs out ${[colName, ...names].map(colLabel).join(", ")} in ${S.envs.find((e) => e.id === env)?.name ?? env}. Other environments and your files are not touched.` });
}

/** The strip above an endpoint: collection, the environment it targets, and its token state. */
export function collectionBar(colName) {
  const col = collectionOf(colName);
  if (!col) return el("div");
  const env = envOf(col);
  // One click switches the environment; the chip carries the environment's own colour.
  const envChips = visibleEnvs().map((e) => el("button", { type: "button", class: "chip env-chip", "aria-pressed": String(e.id === env?.id), title: e.production ? `${e.name}: production, agent runs always need your approval` : e.url ? `${e.name}: ${e.url}` : e.name, onclick: () => { if (e.id !== env?.id) chooseEnv(colName, e.id).catch((x) => toast(x.message, "fail")); } }, envDot(e), e.name));
  const auth = col.profiles.map((p) => {
    const st = p.status[env?.id] ?? "not_logged_in";
    const ok = st === "logged_in" || st === "no_credential_needed";
    const names = p.shared_with?.[env?.id] ?? [];
    const shared = names.length ? `Login shared with ${names.map(colLabel).join(", ")}` : "";
    return el("span", { class: "row" },
      dot(statusKind(st), `${p.name} in ${env?.name}: ${label[st]}`),
      el("span", { class: "hint auth-text", ...(shared ? { title: shared } : {}) }, `${p.name}${p.from ? " via " + p.from.split("/")[0] : ""}: ${label[st]}${shared ? " · shared" : ""}`),
      st === "no_credential_needed" ? null : el("button", { type: "button", class: ok ? "" : "primary", onclick: () => openLogin(colName, p) }, icon("key"), ok ? "Log in again" : "Log in"),
      ok && st !== "no_credential_needed" && !p.from ? el("button", { type: "button", onclick: () => logout(colName, p, env.id) }, icon("logout"), "Log out") : null);
  });
  return el("div", { class: "bar" },
    el("strong", { class: "ell", title: col.title ? `${col.title} · ${col.name}` : col.name }, colLabel(col)),
    el("span", { class: "row", role: "group", "aria-label": "Environment", style: "gap:4px" }, ...envChips),
    env?.url ? el("span", { class: "hint mono ell bar-url", title: env.url + (col.base_path ?? "") }, env.url + (col.base_path ?? "")) : el("span", { class: "chip warn" }, "no URL set"),
    el("span", { class: "grow" }), ...auth);
}

/** The same words where a collection is made and where it is edited. */
export const shareRow = (checked) => checkRow("Share login with matching collections",
  "If another collection also allows this and logs in with the same method and address, one login covers both. Only a token that came from that login is shared.", checked);

export function editCollection(name) {
  const col = collectionOf(name);
  const f = { title: el("input", { value: col.title ?? col.name, placeholder: col.name, autocomplete: "off" }), description: el("input", { value: col.description ?? "", placeholder: "Optional" }), base_path: el("input", { class: "mono-input", value: col.base_path ?? "", placeholder: "/v2 (optional)" }) };
  const cur = envOf(col);
  const envSel = selectField(visibleEnvs().map((e) => ({ value: e.id, label: e.name })), cur?.id);
  const share = shareRow(col.share_login);
  const err = el("div", { class: "chip fail hidden" });
  openModal({
    title: `Collection ${colLabel(name)}`, height: 450,
    body: [el("label", { class: "field" }, el("span", {}, "Name"), f.title, el("span", { class: "hint" }, "What you see in the list. Rename it anytime; logins, flows and history are not affected.")),
      el("div", { class: "hint" }, "Id (folder name, fixed): ", el("span", { class: "mono" }, name)),
      el("label", { class: "field" }, el("span", {}, "Description"), f.description),
      el("label", { class: "field" }, el("span", {}, "Environment"), envSel.node, el("span", { class: "hint" }, "Where requests go. Manage the list and URLs in Settings, Environments.")),
      el("label", { class: "field" }, el("span", {}, "Path prefix"), f.base_path, el("span", { class: "hint" }, "Added after the environment URL, for example /v2. Leave empty for none.")), share.node, err],
    actions: ({ close }) => [el("button", { type: "button", onclick: close }, "Cancel"), el("button", { type: "button", class: "primary", onclick: async () => {
      try {
        await api("/api/ui/collections/update", { name, patch: { title: f.title.value.trim(), description: f.description.value.trim(), environment: envSel.select.value, base_path: f.base_path.value.trim(), share_login: share.c.checked } });
        close(); toast("Collection saved", "ok"); await reload({ force: true }); refreshAll();
      } catch (e) { err.textContent = e.message; err.classList.remove("hidden"); }
    } }, "Save")],
  });
}
