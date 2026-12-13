/** How the lines of the change log read. Pure, so it is tested without a browser. It gets names and ids only, like the AI does. */
import { dayOf, shortDate } from "./payload-days.js";

const WHO = { human: "you", agent: "AI", "outside the tool": "outside the tool" };

/** What a line is about, and where a click on it can go. Nothing deleted can be opened. */
export function logLine(c) {
  const title = (c.kind === "payload" ? c.name ?? c.id : c.kind === "endpoint" ? c.endpoint : c.kind === "collection" ? c.collection : c.id) ?? c.file ?? c.kind;
  const home = c.kind === "payload" ? [c.collection, c.endpoint] : c.kind === "collection" || c.kind === "flow" ? [] : [c.collection];
  const open = c.action !== "deleted" && c.collection && c.endpoint && (c.kind === "endpoint" || c.kind === "payload")
    ? { collection: c.collection, endpoint: c.endpoint, ...(c.kind === "payload" && c.id ? { payload: c.id } : {}) } : null;
  return { title, sub: [c.kind, ...home].filter(Boolean).join(" · "), action: c.action, who: WHO[c.by] ?? c.by, at: c.at, file: c.file, open };
}

/** `changes` newest first, as the server gives them; one group for each day. */
export function logDays(changes, now = new Date()) {
  const today = dayOf(now.toISOString()), yesterday = dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toISOString());
  const days = [];
  for (const c of changes) {
    const day = dayOf(c.at);
    if (days.at(-1)?.day !== day) days.push({ day, label: day === today ? "Today" : day === yesterday ? "Yesterday" : shortDate(new Date(c.at)), lines: [] });
    days.at(-1).lines.push(logLine(c));
  }
  return days;
}
