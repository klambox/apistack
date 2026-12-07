import { el, api, icon, iconButton, toast } from "./dom.js";
import { confirmRemove } from "./modal.js";
import { markdown } from "./markdown.js";

const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

/** What is pasted into a message: who is reporting from where, then each note in full. */
export function bundle(notes, system, now = new Date()) {
  const one = (n) => [`## ${n.title}`, `Kind: ${n.kind}. Written: ${n.created_at}.${n.tool ? ` Written with apistack ${n.tool}.` : ""}${n.os && n.os !== system.os ? ` On ${n.os}.` : ""}`, "", n.body].join("\n");
  return [`# apistack feedback (${notes.length})`, `apistack ${system.tool} | ${system.os} | Node ${system.node} | copied ${now.toISOString()}`, "", notes.map(one).join("\n\n---\n\n"), ""].join("\n");
}

/** Clipboard access can be refused; then the text is put on screen, selected, to be copied by hand. */
async function copy(text, host) {
  for (const n of host.querySelectorAll(".fbk-manual, .fbk-manual-hint")) n.remove();
  try { await navigator.clipboard.writeText(text); toast("Feedback copied", "ok"); return; } catch { /* fall through */ }
  const box = el("textarea", { class: "fbk-manual", readonly: true, "aria-label": "Feedback text to copy" });
  box.value = text;
  // Something the person has to do belongs beside the text, not in a toast that goes away.
  const key = /Mac|iPhone|iPad/.test(navigator.platform) ? "Cmd+C" : "Ctrl+C";
  host.querySelector(".fbk-bar").after(el("div", { class: "hint fbk-manual-hint", role: "status" }, `Copying was blocked. The text below is selected: press ${key}.`), box);
  box.focus(); box.select();
}

/** The Feedback tab of Help: a list, and one note at a time. Everything shown has already been masked by the server. */
export async function feedbackPanel() {
  const host = el("div", { class: "fbk" });
  let data = await api("/api/ui/feedback");

  const remove = (notes, text) => confirmRemove({ title: "Delete feedback?", action: "Delete", keep: notes.length > 1 ? "Keep them" : "Keep it", text,
    run: async () => {
      try { await api("/api/ui/feedback/delete", { ids: notes.map((n) => n.id) }); data = await api("/api/ui/feedback"); list(); toast("Feedback deleted", "ok"); }
      catch (e) { toast(e.message, "fail"); }
    } });

  const warning = () => "Read it before you send it. Masking does not catch everything." + (data.logins_checked ? "" : " Stored logins could not be checked.");

  function list() {
    const notes = data.notes;
    if (!notes.length) return host.replaceChildren(el("p", { class: "muted" }, "Ask your AI to write feedback about a problem or an idea with apistack. Each note appears here."));
    host.replaceChildren(
      el("div", { class: "fbk-bar" },
        el("button", { type: "button", class: "primary", onclick: () => copy(bundle(notes, data.system), host) }, icon("copy"), "Copy all"),
        el("span", { class: "hint" }, warning()),
        el("button", { type: "button", class: "danger", onclick: () => remove(notes, `Delete all ${notes.length} feedback notes? The files are moved to .trash in the workspace. Nothing else is touched.`) }, "Delete all")),
      ...notes.map((n) => el("div", { class: "fbk-row" },
        el("button", { type: "button", class: "fbk-open", onclick: () => one(n) }, el("span", { class: "chip" }, n.kind), el("span", { class: "ell grow" }, n.title), el("span", { class: "fbk-when mono" }, when(n.created_at))),
        iconButton("trash", "Delete this feedback", () => remove([n], `Delete "${n.title}"? The file is moved to .trash in the workspace. Nothing else is touched.`)))));
  }

  function one(n) {
    host.replaceChildren(
      el("div", { class: "fbk-bar" },
        el("button", { type: "button", class: "ghost", onclick: list }, "Back"),
        el("span", { class: "hint" }, warning()),
        el("button", { type: "button", onclick: () => copy(bundle([n], data.system), host) }, icon("copy"), "Copy"),
        el("button", { type: "button", class: "danger", onclick: () => remove([n], `Delete "${n.title}"? The file is moved to .trash in the workspace. Nothing else is touched.`) }, "Delete")),
      el("h3", {}, n.title),
      el("div", { class: "hint mono" }, [n.kind, when(n.created_at), n.tool && `apistack ${n.tool}`, n.os, n.node && `Node ${n.node}`].filter(Boolean).join(" | ")),
      markdown(n.body));
    host.querySelector(".fbk-bar button").focus();
  }

  list();
  return host;
}
