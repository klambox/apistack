import { el, api, icon, toast, envDot } from "./dom.js";
import { confirmRemove } from "./modal.js";
import { selectField } from "./dropdown.js";
import { S, reload, refreshAll } from "./state.js";

const COLORS = ["blue", "teal", "green", "orange", "red", "purple", "pink", "grey"];
const cap = (s) => s[0].toUpperCase() + s.slice(1);

/**
 * Environments are the human's own list: any name, a colour, a URL, and a switch to hide one from the tool.
 * The id behind a name never changes, so renaming keeps saved logins. Hiding removes nothing.
 * Returns the panel for the Settings dialog; it has its own Save button.
 */
export function environmentsPanel() {
  let rows = [], originalIds = [], baseHash = "";
  const resetRows = () => { rows = S.envs.map((e) => ({ id: e.id, name: e.name, color: e.color ?? "grey", url: e.url ?? "", hidden: !!e.hidden, production: !!e.production })); originalIds = S.envs.map((e) => e.id); baseHash = S.envsHash; };   // the hash of what these rows were made from, not of what a later poll sees
  resetRows();
  const list = el("div", { class: "env-list" });
  const err = el("div", { class: "chip fail hidden", style: "height:auto;white-space:normal;border-radius:6px" });

  const draw = () => list.replaceChildren(...rows.map((r, i) => {
    const dot = envDot(r);
    const setDot = () => dot.style.setProperty("--c", `var(--env-${r.color})`);
    const color = selectField(COLORS.map((c) => ({ value: c, label: cap(c) })), r.color, (v) => { r.color = v; setDot(); });
    color.node.style.width = "110px"; color.node.classList.remove("grow");
    const name = el("input", { value: r.name, placeholder: "Name, for example Staging EU", "aria-label": "Environment name", maxlength: "40", oninput: (e) => { r.name = e.target.value; } });
    const url = el("input", { class: "mono-input", value: r.url, placeholder: "https://api.example.test", "aria-label": "Environment URL", oninput: (e) => { r.url = e.target.value; } });
    const prod = el("input", { type: "checkbox", "aria-label": "Production", onchange: (e) => { r.production = e.target.checked; } }); prod.checked = r.production;
    return el("div", { class: "env-row" + (r.hidden ? " is-hidden" : "") },
      el("div", { class: "line" }, dot, color.node, name,
        el("label", { class: "row", style: "gap:6px;flex:none", title: "Every agent run here needs your approval, whatever the endpoint says" }, prod, el("span", { class: "hint" }, "Production")),
        el("button", { type: "button", class: "icon", title: r.hidden ? "Hidden in the tool. Click to show" : "Shown in the tool. Click to hide", "aria-label": r.hidden ? "Show environment" : "Hide environment", onclick: () => { r.hidden = !r.hidden; draw(); } }, icon(r.hidden ? "eyeoff" : "eye")),
        el("button", { type: "button", class: "icon del", title: "Remove environment", "aria-label": "Remove environment", onclick: () => { rows.splice(i, 1); draw(); } }, icon("trash"))),
      el("div", { class: "line" }, url));
  }));
  draw();

  // Offered after a save is refused: it replaces the edits in this panel, so the person decides when.
  const latest = el("button", { type: "button", class: "hidden", style: "justify-self:start", onclick: async () => { await reload({ force: true }); refreshAll(); resetRows(); draw(); err.classList.add("hidden"); latest.classList.add("hidden"); } }, "Discard my edits and load the latest");

  async function save() {
    err.classList.add("hidden"); latest.classList.add("hidden");
    const msg = (m) => { err.textContent = m; err.classList.remove("hidden"); };
    if (rows.some((r) => !r.name.trim())) return msg("Every environment needs a name.");
    if (!rows.some((r) => !r.hidden)) return msg("Keep at least one environment visible.");
    const removed = S.envs.filter((e) => originalIds.includes(e.id) && !rows.some((r) => r.id === e.id));
    if (removed.length && !(await confirmRemoveEnvs(removed.map((e) => e.name)))) return;
    try {
      await api("/api/ui/environments/save", { environments: rows.map((r) => ({ ...r, name: r.name.trim() })), base_hash: baseHash });
      toast("Environments saved", "ok"); await reload({ force: true }); refreshAll(); resetRows(); draw();
    } catch (e) { msg(e.message); if (e.message.includes("changed on disk")) latest.classList.remove("hidden"); }
  }

  return el("div", { class: "env-panel" },
    el("div", { class: "hint" }, "Where requests can go. A collection picks one of these. Hide an environment to take it out of the tool without deleting anything."), list, err, latest,
    el("div", { class: "row" }, el("button", { type: "button", onclick: () => { rows.push({ name: "", color: "blue", url: "", hidden: false, production: false }); draw(); list.lastElementChild?.querySelector("input")?.focus(); list.scrollTop = list.scrollHeight; } }, icon("plus"), "Add environment"),
      el("span", { class: "grow" }), el("button", { type: "button", class: "primary", onclick: save }, "Save environments")));
}

function confirmRemoveEnvs(names) {
  return new Promise((resolve) => confirmRemove({
    title: "Remove environment?", keep: names.length > 1 ? "Keep them" : "Keep it", action: "Remove",
    text: `Remove ${names.join(", ")}? The logins saved for ${names.length > 1 ? "them" : "it"} in your keychain are deleted too. Collections, endpoints and documentation are not touched.`,
    run: () => resolve(true), onKeep: () => resolve(false),
  }));
}
