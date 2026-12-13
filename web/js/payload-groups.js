/**
 * How the chips are grouped. Pure, so it is tested without a browser. A group is { label, oneDay, items }; `oneDay` says the header
 * names a single day, so the chips under it need only the time.
 */
import { dayOf, shortDate, kindOf } from "./payload-days.js";

export const GROUP_BY = [["none", "No group", "byNone"], ["date", "Date", "byDate"], ["type", "Type", "byType"], ["status", "Status", "byStatus"]];   // id, name, icon
export const PERIOD = 20;   // older than this week: a period holds this many, and more when its last day needs them
export const SMALL = 5;     // the oldest period of a year, with fewer than this, joins the one before it

const TYPES = [["example", "Examples"], ["saved", "User"], ["history", "History"], ["execute", "Execute"]];
const STATUSES = ["2xx", "3xx", "4xx", "5xx", "No answer", "Never run"];

/** When it was last sent. A saved payload that never ran has none. */
export const sentAt = (it) => [...(it.uses ?? []), it.last_run?.at].filter(Boolean).sort().pop();
const touched = (it) => sentAt(it) ?? it.updated_at ?? "";
const newest = (a, b) => touched(b).localeCompare(touched(a));
// saved and history mixed, newest first; what Play ran comes after them
const byRun = (a, b) => Number(a.kind === "execute") - Number(b.kind === "execute") || newest(a, b);
const bucket = (list, key) => list.reduce((m, x) => m.set(key(x), [...(m.get(key(x)) ?? []), x]), new Map());
const status = (it) => { const s = it.last_run?.status; return s === undefined ? "Never run" : s === 0 ? "No answer" : `${Math.floor(s / 100)}xx`; };

/** Older than this week, newest first: periods that never cut a day in two, never cross a year, and leave no small tail. */
function periods(older, thisYear) {
  const out = [];
  const at = (it) => new Date(sentAt(it));
  for (const [year, list] of [...bucket(older, (it) => at(it).getFullYear())].sort((a, b) => b[0] - a[0])) {
    const full = [];
    let open = [];
    for (const day of bucket([...list].sort(newest), (it) => dayOf(sentAt(it))).values()) {
      open.push(...day);
      if (open.length >= PERIOD) { full.push(open); open = []; }
    }
    if (open.length) { if (open.length < SMALL && full.length) full.at(-1).push(...open); else full.push(open); }
    for (const items of full) {
      const to = sentAt(items[0]), from = sentAt(items.at(-1)), one = dayOf(from) === dayOf(to);
      const label = (one ? shortDate(new Date(to)) : `${shortDate(new Date(from))} – ${shortDate(new Date(to))}`) + (year === thisYear ? "" : ` ${year}`);
      out.push({ label, oneDay: one, items: [...items].sort(byRun) });
    }
  }
  return out;
}

function byDate(chips, now) {
  const back = (n) => dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n));
  const today = back(0), yesterday = back(1), week = back(now.getDay());   // weeks start on Sunday, like the calendar
  const dated = chips.filter((it) => kindOf(it) !== "example" && sentAt(it));
  const day = (it) => dayOf(sentAt(it));
  const near = (label, fit, oneDay) => ({ label, oneDay, items: dated.filter(fit).sort(byRun) });
  return [
    { label: "Examples", items: chips.filter((it) => kindOf(it) === "example") },
    near("Today", (it) => day(it) >= today, true),
    near("Yesterday", (it) => day(it) === yesterday, true),
    near("This week", (it) => day(it) >= week && day(it) < yesterday, false),
    ...periods(dated.filter((it) => day(it) < week && day(it) < yesterday), now.getFullYear()),
    { label: "User, not run yet", items: chips.filter((it) => kindOf(it) !== "example" && !sentAt(it)).sort(newest) },
  ];
}

/** `chips` come in the order the ungrouped list shows them. */
export function groupChips(chips, by, now = new Date()) {
  const groups = by === "date" ? byDate(chips, now)
    : by === "type" ? TYPES.map(([kind, label]) => ({ label, items: chips.filter((it) => kindOf(it) === kind).sort(newest) }))
    : by === "status" ? STATUSES.map((label) => ({ label, items: chips.filter((it) => status(it) === label).sort(newest) }))
    : [{ label: "", items: chips }];
  return groups.filter((g) => g.items.length);
}
