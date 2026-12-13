import { jsonViewer } from "./jsonview.js";
import { wordmark } from "./wordmark.js";
import { el, api, icon, logo, iconButton, popover, closePopovers, store, toast, envDot } from "./dom.js";
import { buildSidebar } from "./sidebar.js";
import { buildMain } from "./docs.js";
import { reload, setSection, select, S } from "./state.js";
import { buildPayloadPanel, showPayload } from "./payloads.js";
import { logDays } from "./recent-log.js";
import { openSettings } from "./settings.js";
import { openHelp } from "./help.js";
import { onLock, refreshLock } from "./lock.js";
import { openModal, confirmRemove } from "./modal.js";
import { heldCount, clearRuns, onRunsChange } from "./history.js";
import { buildWatchPanel } from "./watch-panel.js";
import { buildSideResizer } from "./sidewidth.js";
import { alignHeadLine } from "./headline.js";
import { buildTabs } from "./tabs.js";
import { centerInk } from "./inkcenter.js";

centerInk();
const app = document.getElementById("app");
const theme = () => document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");

const side = el("aside", { class: "side" });
const main = el("main", { class: "main" });
const wsName = el("span", { class: "ws-name" }, "…");
const version = el("span", { class: "ver" });
// The title carries what a narrow panel cuts off; a problem is red and wraps, so it is never cut.
const showWorkspace = (text, bad = false) => { wsName.textContent = text; wsName.title = text; wsName.classList.toggle("bad", bad); };
const inboxBtn = iconButton("inbox", "Inbox for the agent", () => openInbox(inboxBtn), { "aria-haspopup": "dialog", "aria-expanded": "false" });
const logBtn = iconButton("log", "Recent changes", () => openLog(logBtn), { "aria-haspopup": "dialog", "aria-expanded": "false" });
const clearRunsBtn = iconButton("clear", "Clear held run results", () => confirmClearRuns(), { class: "icon" });
const approvalsBtn = iconButton("shield", "Approvals waiting for you", () => openApprovals(approvalsBtn), { class: "icon hidden", "aria-haspopup": "dialog", "aria-expanded": "false" });
const lockBtn = iconButton("lock", "Token vault is locked. Click to unlock", () => openSettings("tokens"), { class: "icon hidden" });
onLock((locked) => lockBtn.classList.toggle("hidden", !locked));
const themeBtn = iconButton("sun", "Switch theme", () => { const t = theme() === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = t; store.set("theme", t); drawTheme(); });
const settingsBtn = iconButton("settings", "Settings", () => openSettings(), { "aria-haspopup": "dialog" });
const helpBtn = iconButton("help", "Help", () => openHelp(), { "aria-haspopup": "dialog" });
const menuBtn = iconButton("menu", "Collections", () => side.classList.toggle("open"), { class: "icon only-narrow" });
function drawTheme() { themeBtn.replaceChildren(icon(theme() === "dark" ? "sun" : "moon")); themeBtn.title = themeBtn.ariaLabel = theme() === "dark" ? "Switch to light theme" : "Switch to dark theme"; }
function setBadge(btn, n, warn, what) { btn.querySelector(".badge")?.remove(); if (n > 0) btn.append(el("span", { class: "badge" + (warn ? " warn" : ""), "data-tip": `${n} ${what}`, role: "img", "aria-label": `${n} ${what}` }, String(n))); }

/** Held results live in this browser (history.js). The badge counts them; the button empties them after saying what is and is not touched. */
function drawHeld(n) {
  setBadge(clearRunsBtn, n, false, n === 1 ? "held run result" : "held run results");
  clearRunsBtn.disabled = n === 0;
  clearRunsBtn.title = clearRunsBtn.ariaLabel = n ? `Clear ${n} held run result${n === 1 ? "" : "s"}` : "No held run results";
}
function confirmClearRuns() {
  const n = heldCount();
  if (!n) return;
  confirmRemove({ title: "Clear held run results?", action: "Clear",
    text: `${n} result${n === 1 ? "" : "s"} you ran from this page will be removed from this browser. Nothing is sent to the API, and the workspace, the audit log and the agent's runs are not touched.`,
    run: () => { clearRuns(); toast("Run results cleared", "ok"); } });
}
onRunsChange(drawHeld); drawHeld(heldCount());

app.append(
  el("header", { class: "top" }, menuBtn,
    // As wide as the left panel, so the tabs start where the page in the middle does.
    el("div", { class: "top-side" }, el("h1", { class: "brand", "aria-label": "apistack" }, logo(22), wordmark()), version),
    buildTabs(undefined, setSection),
    el("span", { class: "grow" }), lockBtn, approvalsBtn, clearRunsBtn, inboxBtn, themeBtn, helpBtn, logBtn, settingsBtn),
  el("div", { class: "body" }, side, main));
const bodyEl = app.querySelector(".body");
drawTheme();
buildSidebar(side, wsName);
buildPayloadPanel(side);
buildMain(main);
buildWatchPanel(bodyEl);
buildSideResizer(bodyEl, side);
alignHeadLine(side, main);

/*
 * Both header lists are laid out the same way: a section for what is still open, with the action that decides all of it (the agent sees
 * the result), and a section for what is finished, with Clear, which only hides those rows in this browser.
 */
const OPEN_STATES = ["new", "seen", "needs_human"];
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** A section title with its one bulk action on the right. The button stays, disabled, when there is nothing to act on. */
const sectionHead = (title, label, n, tip, onclick) => el("div", { class: "head pop-head" }, el("span", { class: "grow" }, title),
  el("button", { type: "button", class: "ghost", title: tip, disabled: n ? null : true, onclick }, n ? `${label} (${n})` : label));
/* "Cleared up to" is the newest finish time among the rows that were cleared, taken from the records and not from this machine's
   clock. Times are compared as moments, not as text: an agent may write them with another offset or without milliseconds. A time that
   cannot be read is always shown. */
const when = (iso) => { const t = Date.parse(iso); return Number.isNaN(t) ? Infinity : t; };
const clearedAt = (key) => Number(store.get(key, 0)) || 0;
const markCleared = (key, times) => store.set(key, times.map(when).filter(Number.isFinite).reduce((a, b) => Math.max(a, b), clearedAt(key)));
const decidedTime = (h) => h.decided_at ?? h.created_at;
const resolvedTime = (it) => it.resolution?.at ?? it.created_at;
const shownHistory = (rows) => rows.filter((h) => when(decidedTime(h)) > clearedAt("approvalsClearedAt"));

async function openInbox(anchor) {
  const items = (await api("/api/agent/inbox?all=1")).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const open = items.filter((it) => OPEN_STATES.includes(it.status));
  const closed = items.filter((it) => !OPEN_STATES.includes(it.status) && when(resolvedTime(it)) > clearedAt("inboxClearedAt"));
  const box = popover(anchor, (b) => {
    const resolve = async (it, status, note) => { await api("/api/ui/inbox/resolve", { id: it.id, status, note }); box._close(); refreshInfo(); };
    const row = (it) => el("div", { class: "item" },
      el("div", { class: "row" }, el("span", { class: "chip " + (it.kind === "request" ? "accent" : "") }, it.kind), el("span", { class: "mono ell grow" }, it.type), el("span", { class: "chip" + (it.status === "new" ? " warn" : "") }, it.status)),
      it.message ? el("div", {}, it.message) : null,
      it.target ? el("div", { class: "hint mono" }, Object.values(it.target).join(" / ")) : null,
      it.resolution?.note ? el("div", { class: "hint" }, "Agent note: " + it.resolution.note) : null,
      OPEN_STATES.includes(it.status) ? el("div", { class: "row" },
        el("button", { type: "button", onclick: () => resolve(it, "done", "Closed by the human in the UI.") }, "Mark done"),
        el("button", { type: "button", class: "ghost", onclick: () => resolve(it, "dismissed", "Dismissed by the human in the UI.") }, "Dismiss")) : null);
    const dismissAll = () => confirmRemove({ title: "Dismiss all inbox items?", action: "Dismiss all",
      text: `${plural(open.length, "open item")} will be closed as dismissed, including requests the agent is waiting on. The agent sees them as dismissed; nothing else is touched.`,
      run: async () => { try { const r = await api("/api/ui/inbox/dismiss-all", { ids: open.map((it) => it.id) }); toast(`Dismissed ${plural(r.dismissed, "item")}`, "ok"); } catch (e) { toast(e.message, "fail"); } box._close(); refreshInfo(); } });
    const clear = () => confirmRemove({ title: "Clear closed inbox items?", action: "Clear",
      text: `${plural(closed.length, "closed item")} will be hidden from this list in this browser. The files in the workspace, the audit log and what the agent sees are not touched.`,
      run: () => { markCleared("inboxClearedAt", closed.map(resolvedTime)); box._close(); toast("Closed items cleared", "ok"); } });
    b.append(
      sectionHead("Inbox: open", "Dismiss all", open.length, "Close every open item as dismissed. The agent sees this.", dismissAll),
      el("div", { class: "list" }, el("div", { class: "hint" }, "The agent reads these at the start and end of a session."), ...(open.length ? open.map(row) : [el("div", { class: "empty" }, "Nothing open. Edits you make and requests you leave for the agent show up here.")])),
      sectionHead("Closed", "Clear", closed.length, "Hide the closed items in this browser", clear),
      el("div", { class: "list" }, ...(closed.length ? closed.slice(0, 40).map(row) : [el("div", { class: "empty" }, "No closed items to show.")])));
  }, { width: 420 });
}

const LOG_DAYS = 30;
const time = (iso) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** What changed in the workspace and who did it: the same list the AI asks for, with a way to go to what is still there. */
async function openLog(anchor) {
  const since = new Date(Date.now() - LOG_DAYS * 86_400_000).toISOString();
  let r;
  try { r = await api(`/api/agent/recent?limit=200&since=${encodeURIComponent(since)}`); } catch (e) { return toast(e.message, "fail"); }
  const box = popover(anchor, (b) => {
    const go = async (to) => {
      box._close();
      if (to.payload) return showPayload(to.collection, to.endpoint, to.payload);
      if (await document.querySelector("nav.tabs").go("docs")) await select(to.collection, to.endpoint);
    };
    // A timeline: the time stands left of one line, so a day or an hour is found by running the eye down it.
    const node = () => el("span", { class: "log-node", "aria-hidden": "true" });
    const row = (line) => el(line.open ? "button" : "div", { class: "log-row", type: line.open ? "button" : null, onclick: line.open ? () => go(line.open) : null },
      el("span", { class: "log-time" }, time(line.at)), node(),
      el("span", { class: "log-title ell", title: line.file ?? line.title }, line.title),
      el("span", { class: "chip" + (line.action === "deleted" ? " fail" : "") }, line.action),
      el("span", { class: "hint log-sub ell" }, line.sub),
      el("span", { class: "hint log-by" }, line.who));
    const day = (d) => el("section", { class: "log-group" },
      el("h3", { class: "log-day" }, node(), el("span", {}, d.label), el("span", { class: "hint" }, plural(d.lines.length, "change"))),
      ...d.lines.map(row));
    const days = logDays(r.changes);
    b.append(el("div", { class: "head" }, `Recent changes (last ${LOG_DAYS} days)`),
      el("div", { class: "list" },
        ...(days.length ? days.map(day)
          : [el("div", { class: "empty" }, "Nothing changed. Endpoints, payloads and folders that are added, edited or deleted show up here.")]),
        r.more ? el("div", { class: "hint" }, `${plural(r.more, "older change")} not shown.`) : null,
        r.complete ? null : el("div", { class: "hint" }, "The audit log is very long: who made the oldest changes may be missing.")));
  }, { width: 640 });
  box.classList.add("logpop");
}

const VIA = { ui: "in the UI", mcp_elicitation: "in the chat" };
const ago = (iso) => { const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
/** One finished approval: what it was for, how it ended and where the person answered (chat or UI). A plain line; the request itself is not repeated. */
const historyRow = (h) => el("div", { class: "item" }, el("div", { class: "row", style: "align-items:center;gap:8px" },
  el("span", { class: "chip " + (h.status === "approved" ? "ok" : h.status === "denied" ? "" : "fail") }, h.status),
  el("span", { class: "mono ell grow", title: `${h.collection}/${h.endpoint} · ${h.env}` }, `${h.collection}/${h.endpoint}`),
  el("span", { class: "chip", "data-tip": h.decided_client ? `Answered in the dialog of ${h.decided_client}` : "Answered in this web UI" }, VIA[h.decided_via] ?? h.decided_via)),
  el("div", { class: "hint" }, `${h.env} · ${ago(h.decided_at ?? h.created_at)}`));

async function openApprovals(anchor) {
  const list = await api("/api/ui/approvals?status=pending&all=1");
  const history = shownHistory(await api("/api/ui/approvals/history").catch(() => []));
  const box = popover(anchor, (b) => {
    const denyAll = () => confirmRemove({ title: "Deny all waiting requests?", action: "Deny all",
      text: `${plural(list.length, "request")} waiting for you will be denied and not sent. The agent sees them as denied; they stay in the history and the audit log.`,
      run: async () => { try { const r = await api("/api/ui/approvals/deny-all", { ids: list.map((a) => a.id) }); toast(`Denied ${plural(r.denied, "request")}${r.skipped ? `, ${r.skipped} already answered` : ""}`, "ok"); } catch (e) { toast(e.message, "fail"); } box._close(); refreshInfo(); } });
    const clear = () => confirmRemove({ title: "Clear recent decisions?", action: "Clear",
      text: `${plural(history.length, "decision")} will be hidden from this list in this browser. The approval records, the audit log and what the agent sees are not touched.`,
      run: () => { markCleared("approvalsClearedAt", history.map(decidedTime)); box._close(); toast("Decisions cleared", "ok"); refreshInfo(); } });
    b.append(sectionHead("Waiting for your approval", "Deny all", list.length, "Deny every waiting request. The agent sees this.", denyAll), el("div", { class: "list" }, ...(list.length ? list.map((a) => el("div", { class: "item" },
      a.error ? el("div", { class: "chip fail" }, a.error) : el("div", { class: "grow", style: "min-width:0" },
        el("div", { class: "mono", style: "overflow-wrap:anywhere" }, a.method + " " + a.url),
        el("div", { class: "hint" }, `${a.collection}/${a.endpoint} · ${a.env} · safety: ${a.safety} — ${a.reason}`),
        a.body !== undefined ? jsonViewer(a.body, { max: 140 }) : null,
        a.stale ? el("div", { class: "chip fail" }, "Changed since it was requested. Approving will be refused.") : null),
      el("div", { class: "row" },
        el("button", { type: "button", class: "primary", disabled: a.error ? true : null, onclick: async () => { const r = await api("/api/ui/approvals/approve", { id: a.id }); toast(`Approval ${r.status}${r.error ? ": " + r.error : ""}`, r.status === "approved" ? "ok" : "fail"); box._close(); refreshInfo(); } }, "Approve"),
        el("button", { type: "button", class: "deny", onclick: async () => { await api("/api/ui/approvals/deny", { id: a.id }); box._close(); refreshInfo(); } }, "Deny")))) : [el("div", { class: "empty" }, "Nothing waiting.")])),
      sectionHead("Recent decisions (last 7 days)", "Clear", history.length, "Hide these decisions in this browser", clear),
      el("div", { class: "list" }, ...(history.length ? history.slice(0, 20).map(historyRow) : [el("div", { class: "empty" }, "No decisions to show.")])));
  }, { width: 460 });
}

async function refreshInfo() {
  try {
    const info = await (await fetch("/api/agent/info")).json();
    S.info = info;
    showWorkspace(info.name);
    version.textContent = info.version ? "v" + info.version : "";
    setBadge(inboxBtn, info.inbox_waiting, false, info.inbox_waiting === 1 ? "item waiting in the inbox" : "items waiting in the inbox");
    const pending = await api("/api/ui/approvals?status=pending");
    // The button stays while there is something to look back at, so the history is reachable; the badge counts only what waits for you.
    const recent = pending.length ? [1] : shownHistory(await api("/api/ui/approvals/history").catch(() => []));
    approvalsBtn.classList.toggle("hidden", pending.length === 0 && recent.length === 0);
    setBadge(approvalsBtn, pending.length, true, pending.length === 1 ? "approval waiting for you" : "approvals waiting for you");
    await reload(); refreshLock();
  } catch (e) { showWorkspace(/token/i.test(e.message) ? "session ended: reload this page" : "server unreachable", true); }
}
await refreshInfo();
// The agent can add approvals and inbox items at any time. Polling never rebuilds an editor, only changed data.
setInterval(() => { if (document.visibilityState === "visible") refreshInfo(); }, 5000);
