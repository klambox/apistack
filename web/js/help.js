import { el, api, icon, store } from "./dom.js";
import { openModal } from "./modal.js";
import { inline } from "./markdown.js";
import { feedbackPanel } from "./feedback.js";

const TABS = [["about", "About"], ["guide", "Guide"], ["feedback", "Feedback"]];

/** One dialog, the same size as Settings, with a tab per topic. The tab last open is remembered. */
export function openHelp(tab = store.get("helpTab", "about")) {
  const panel = el("div", { class: "set-panel scroll" });
  const nav = el("div", { class: "set-nav", role: "tablist" });
  let current = TABS.some(([id]) => id === tab) ? tab : "about";
  const show = async (id) => {
    current = id; store.set("helpTab", id);
    nav.replaceChildren(...TABS.map(([t, label]) => el("button", { type: "button", role: "tab", "aria-selected": String(t === id), onclick: () => show(t) }, label)));
    panel.replaceChildren(el("div", { class: "hint" }, "Loading…"));
    let node;
    try { node = id === "guide" ? guidePanel() : id === "feedback" ? await feedbackPanel() : await aboutPanel(); }
    catch (e) { node = el("div", { class: "hint" }, e.message); }
    if (current === id) panel.replaceChildren(node);
  };
  openModal({ title: "Help", width: 780, height: 470, body: el("div", { class: "settings" }, nav, panel), actions: ({ close }) => [el("button", { type: "button", onclick: close }, "Close")] });
  show(current);
}

async function aboutPanel() {
  const a = await api("/api/ui/about");
  const facts = [["Version", a.version], ["Author", a.author], ["License", a.license]];
  const list = (items) => el("ul", { class: "help-list" }, ...items.map((t) => el("li", {}, ...inline(t))));
  return el("div", { class: "help-body" },
    el("h3", {}, a.name),
    el("p", { class: "muted" }, a.description),
    el("dl", { class: "help-facts" }, ...facts.flatMap(([k, v]) => [el("dt", {}, k), el("dd", { class: "mono" }, v ?? "")]),
      el("dt", {}, "Source"), el("dd", { class: "mono" }, el("a", { href: a.source, target: "_blank", rel: "noopener noreferrer" }, a.source.replace("https://", "")))),
    a.latest ? el("div", { class: "help-notes" }, el("div", { class: "help-label" }, `What is new in ${a.latest.version}`), list(a.latest.changes)) : null);
}

const GUIDE = [
  ["Start: workspace and collections", ["A workspace is a folder of plain files, kept outside this tool. Press + beside the workspace name to make a collection, then add endpoints to it.", "Endpoint files can also be written by your AI, or imported from an OpenAPI document with apistack import."]],
  ["Send a request", ["Pick an endpoint, choose the environment of its collection, fill the parameters or the body and press Send.", "What a real response looked like is kept apart from the documented contract until you press Promote."]],
  ["Environments and login", ["Environments are yours to edit in Settings: name, colour, URL, and whether it is production.", "Log in per environment. Credentials stay in your keychain or token store; your AI never sees them."]],
  ["Watch and variables", ["Press the eye beside a response value to watch it. The Watch panel on the right edge keeps the latest value.", "Add your own values with Add variable. An empty field offers a matching value; press Use to take it."]],
  ["Work with your AI", ["Run apistack init, or apistack agents, so the workspace has an AGENTS.md that tells the AI how to work. Connect it over MCP if it can.", "Leave requests in the inbox. Destructive and production runs, and endpoints marked for it, wait for your approval."]],
  ["Feedback about the tool", ["Write a note yourself under Feedback, or ask your AI to write one about a problem or an idea with apistack itself. You can edit either.", "Read it, then Copy it and send it to whoever maintains your copy of the tool. Nothing is sent for you."]],
  ["After an update", ["The first time a newer version opens a workspace, a tool updated item is left in the inbox, so your AI learns what changed and what to do."]],
];

/** Our own disclosure rows: the browser's marker for <details> differs per platform. */
function guidePanel() {
  const open = new Set(store.get("helpOpen", [0]));
  return el("div", { class: "help-body" }, ...GUIDE.map(([title, paragraphs], i) => {
    const body = el("div", { class: "help-fold-body" }, ...paragraphs.map((p) => el("p", {}, p)));
    const head = el("button", { type: "button", class: "help-fold", "aria-expanded": String(open.has(i)) }, icon("chevron"), el("span", {}, title));
    body.hidden = !open.has(i);
    head.addEventListener("click", () => {
      const now = body.hidden; body.hidden = !now; head.setAttribute("aria-expanded", String(now));
      if (now) open.add(i); else open.delete(i);
      store.set("helpOpen", [...open]);
    });
    return el("section", { class: "help-section" }, head, body);
  }));
}
