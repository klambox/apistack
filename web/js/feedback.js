import { el, api, icon, iconButton, toast, store } from "./dom.js";
import { selectField } from "./dropdown.js";
import { confirmRemove } from "./modal.js";
import { markdown } from "./markdown.js";

const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

const KINDS = [{ value: "bug", label: "Bug" }, { value: "idea", label: "Idea" }, { value: "question", label: "Question" }];
// Text not yet saved, by note id ("new" for a new one), so closing the window by accident loses nothing.
const drafts = () => store.get("feedbackDrafts", {});
const setDraft = (key, value) => { const all = drafts(); if (value) all[key] = value; else delete all[key]; store.set("feedbackDrafts", all); };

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

/** The Feedback tab of Help: a list, one note at a time, and a form to write or edit one. Notes shown have been masked by the server; the form has the file as it is. */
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
    const unsaved = drafts().new ? el("div", { class: "row" }, el("span", { class: "hint" }, "You have a new note that is not saved yet."), el("button", { type: "button", onclick: () => form() }, "Continue it")) : null;
    const add = () => el("button", { type: "button", class: "primary", onclick: () => form() }, icon("plus"), "New feedback");
    if (!notes.length) return host.replaceChildren(
      el("p", { class: "muted" }, "Write your own, or ask your AI to write one about a problem or an idea with apistack. Each note appears here."),
      ...(unsaved ? [unsaved] : [el("div", {}, add())]));
    host.replaceChildren(
      el("div", { class: "fbk-bar" },
        el("button", { type: "button", class: "primary", onclick: () => copy(bundle(notes, data.system), host) }, icon("copy"), "Copy all"),
        iconButton("plus", "New feedback", () => form()),
        el("span", { class: "hint" }, warning()),
        iconButton("trash", "Delete all feedback", () => remove(notes, `Delete all ${notes.length} feedback notes? The files are moved to .trash in the workspace and deleted from there after 30 days. Nothing else is touched.`), { class: "icon del" })),
      ...(unsaved ? [unsaved] : []),
      ...notes.map((n) => el("div", { class: "fbk-row" },
        el("button", { type: "button", class: "fbk-open", onclick: () => one(n) }, el("span", { class: "chip" }, n.kind), el("span", { class: "ell grow" }, n.title), el("span", { class: "fbk-when mono" }, when(n.created_at))),
        iconButton("trash", "Delete this feedback", () => remove([n], `Delete "${n.title}"? The file is moved to .trash in the workspace and deleted from there after 30 days. Nothing else is touched.`), { class: "icon del" }))));
  }

  function one(n) {
    host.replaceChildren(
      el("div", { class: "fbk-bar" },
        el("button", { type: "button", class: "ghost", onclick: list }, "Back"),
        el("span", { class: "hint" }, warning()),
        iconButton("copy", "Copy this feedback", () => copy(bundle([n], data.system), host)),
        iconButton("edit", "Edit this feedback", () => form(n.id)),
        iconButton("trash", "Delete this feedback", () => remove([n], `Delete "${n.title}"? The file is moved to .trash in the workspace and deleted from there after 30 days. Nothing else is touched.`), { class: "icon del" })),
      el("h3", {}, n.title),
      el("div", { class: "hint mono" }, [n.kind, when(n.created_at), n.tool && `apistack ${n.tool}`, n.os, n.node && `Node ${n.node}`].filter(Boolean).join(" | ")),
      markdown(n.body));
    host.querySelector(".fbk-bar button").focus();
  }

  async function form(id) {
    const key = id ?? "new";
    let source = { title: "", kind: "bug", body: "" };
    if (id) { try { source = await api("/api/ui/feedback/source?id=" + encodeURIComponent(id)); } catch (e) { return toast(e.message, "fail"); } }
    const kindOf = (k) => (KINDS.some((x) => x.value === k) ? k : "bug");
    const start = drafts()[key] ?? { title: source.title, kind: kindOf(source.kind), body: source.body, hash: source.hash };
    const now = { ...start };
    const dirty = () => now.title !== source.title || now.body !== source.body || now.kind !== kindOf(source.kind);
    const keep = () => setDraft(key, dirty() ? now : null);
    const back = async () => { data = await api("/api/ui/feedback"); const n = data.notes.find((x) => x.id === id); if (n) one(n); else list(); };
    const title = el("input", { value: now.title, maxlength: "150", placeholder: "Save fails after editing the file elsewhere", "aria-label": "Title", oninput: (e) => { now.title = e.target.value; keep(); } });
    const kind = selectField(KINDS, now.kind, (v) => { now.kind = v; keep(); });
    const body = el("textarea", { class: "fbk-text", maxlength: "20000", "aria-label": "Text, Markdown", placeholder: "## What I did\n\n## Expected\n\n## What happened\n\n## How to reproduce", oninput: (e) => { now.body = e.target.value; keep(); } });
    body.value = now.body;
    const err = el("div", { class: "chip fail hidden", style: "height:auto;white-space:normal;border-radius:6px" });
    const latest = el("button", { type: "button", class: "hidden", style: "justify-self:start", onclick: () => { setDraft(key, null); form(id); } }, "Discard my edits and load the latest");
    const cancel = () => {
      if (!dirty()) { setDraft(key, null); return back(); }
      confirmRemove({ title: "Discard your text?", action: "Discard", keep: "Keep editing", text: id ? "Your changes to this note are dropped. The saved file is not touched." : "This new note is not saved and will be gone.", run: () => { setDraft(key, null); back(); } });
    };
    const save = async () => {
      err.classList.add("hidden"); latest.classList.add("hidden");
      try {
        const r = await api("/api/ui/feedback/save", { ...(id ? { id, base_hash: now.hash } : {}), title: now.title, kind: now.kind, body: now.body });
        setDraft(key, null); id = r.id; toast("Feedback saved", "ok"); await back();
      } catch (e) { err.textContent = e.message; err.classList.remove("hidden"); if (e.message.includes("changed on disk")) latest.classList.remove("hidden"); }
    };
    host.replaceChildren(
      el("div", { class: "fbk-bar" },
        iconButton("x", "Cancel", cancel),
        el("span", { class: "hint" }, "Leave out passwords, tokens, real addresses and business data: you will be sending this."),
        el("button", { type: "button", class: "primary commit", onclick: save }, "Save")),
      err, latest,
      el("label", { class: "field" }, el("span", {}, "Title"), title),
      el("div", { class: "fbk-kind" }, el("span", { class: "lbl" }, "Kind"), kind.node),
      el("label", { class: "field" }, el("span", {}, "Text"), body));
    (id ? body : title).focus();
  }

  list();
  return host;
}
