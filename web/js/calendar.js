/**
 * When payloads were sent, as a year of days (folded: a strip of weeks). It only draws: the days, the chosen range and what happens on a
 * click come from the caller. Days are the person's own, whatever zone the times were recorded in.
 */
import { el, icon } from "./dom.js";
import { dayOf, monthName, parseDay, shift, shortDate, spanOf } from "./payload-days.js";

const DAY = 86_400_000;
const nice = (day) => shortDate(parseDay(day));
const words = (range) => { const s = spanOf(range); return !s ? "All time" : s[0] === s[1] ? nice(s[0]) : `${nice(s[0])} to ${nice(s[1])}`; };
const plural = (n) => `${n || "No"} payload${n === 1 ? "" : "s"}`;
const level = (n) => ` l${Math.min(4, n)}`;

export function calendar({ what, days, range, expanded, keepDays, shown, count, onToggle, onRange }) {
  const today = new Date(), todayKey = dayOf(today);
  const start = shift(today, -(52 * 7 + today.getDay()));   // a Sunday, 53 columns back
  const span = spanOf(range);
  const oldest = keepDays > 0 ? dayOf(shift(today, -keepDays)) : "";   // nothing older is kept, so those cells are fainter
  const toggle = el("button", { type: "button", class: "icon pl-caltoggle", "aria-expanded": String(expanded), title: expanded ? "Collapse the calendar" : "Expand the calendar", "aria-label": expanded ? "Collapse the calendar" : "Expand the calendar", onclick: onToggle }, icon("chevron"));
  const cell = (props, keys) => {
    const c = el("button", { type: "button", ...props });
    c.addEventListener("keydown", (e) => { const to = keys(e.key); if (to === undefined) return; e.preventDefault(); e.stopPropagation(); c.parentNode.querySelector(to)?.focus(); });
    return c;
  };
  const monthAt = (date, column) => el("span", { class: "pl-mon", style: `grid-column:${column} / span 3;grid-row:1` }, monthName(date));

  if (!expanded) {
    const cells = [], months = [];
    for (let w = 0; w < 53; w++) {
      const from = dayOf(shift(start, w * 7)), end = dayOf(shift(start, w * 7 + 6)), to = end > todayKey ? todayKey : end;
      const sent = new Set();
      for (let i = 0; i < 7; i++) for (const x of days.get(dayOf(shift(start, w * 7 + i))) ?? []) sent.add(x);
      for (let i = 0; i < 7; i++) { const d = shift(start, w * 7 + i); if (d.getDate() === 1) months.push(monthAt(d, Math.min(w + 1, 51))); }
      const on = !!span && to >= span[0] && from <= span[1];
      const label = `${plural(sent.size)} in the week of ${nice(from)}${to < oldest ? " (older than history is kept)" : ""}`;
      cells.push(cell({ class: `pl-cell${level(sent.size)}${on ? " on" : ""}${to < oldest ? " old" : ""}`, style: `grid-column:${w + 1};grid-row:2`, "data-tip": label, "aria-label": label, "aria-pressed": String(on), tabindex: w === 52 ? "0" : "-1", "data-w": String(w),
        onclick: () => onRange(range?.from === from && range?.to === to ? null : { from, to }, `.pl-cell[data-w="${w}"]`) },
      (key) => ({ ArrowLeft: `[data-w="${w - 1}"]`, ArrowRight: `[data-w="${w + 1}"]` })[key]));
    }
    // A small triangle under the week the payload on screen was last used.
    const w = shown ? Math.floor(Math.round((parseDay(dayOf(shown)) - start) / DAY) / 7) : -1;
    const here = w >= 0 && w <= 52 ? el("span", { class: "pl-here", style: `grid-column:${w + 1};grid-row:3`, title: `Shown payload: ${nice(dayOf(shown))}` }) : null;
    return el("section", { class: "pl-card pl-cal mini", "aria-label": "Days payloads were sent" }, toggle, what,
      el("div", { class: "pl-grid weeks" + (span ? " dim" : "") }, ...months, ...cells, ...(here ? [here] : [])),
      el("span", { class: "pl-slot" }, range ? el("button", { type: "button", class: "chip", title: "Show all time", onclick: () => onRange(null, ".pl-caltoggle") }, words(range), icon("x")) : ""));
  }

  const cells = [], months = [];
  for (let i = 0, date = start; date <= today; date = shift(start, ++i)) {
    const d = dayOf(date), n = days.get(d)?.size ?? 0, column = Math.floor(i / 7) + 2, row = (i % 7) + 2;
    if (date.getDate() === 1) months.push(monthAt(date, column + (row > 2 ? 1 : 0)));
    const on = !!span && d >= span[0] && d <= span[1];
    const label = `${plural(n)} on ${nice(d)}${d < oldest ? " (older than history is kept)" : ""}`;
    const to = (step) => `[data-d="${dayOf(shift(date, step))}"]`;
    cells.push(cell({ class: `pl-cell${level(n)}${on ? " on" : ""}${d < oldest ? " old" : ""}`, style: `grid-column:${column};grid-row:${row}`, "data-tip": label, "aria-label": label, "aria-pressed": String(on), tabindex: d === (span?.[1] ?? todayKey) ? "0" : "-1", "data-d": d,
      // Shift-click stretches the range to this day.
      onclick: (e) => onRange(e.shiftKey && span ? { from: d < span[0] ? d : span[0], to: d > span[0] ? d : span[0] } : range?.from === d && range?.to === d ? null : { from: d, to: d }, `.pl-cell[data-d="${d}"]`) },
    (key) => ({ ArrowLeft: to(-7), ArrowRight: to(7), ArrowUp: to(-1), ArrowDown: to(1) })[key]));
  }
  const weekdays = ["Mon", "Wed", "Fri"].map((t, i) => el("span", { class: "pl-dow", style: `grid-column:1;grid-row:${3 + i * 2}` }, t));
  const quick = [["All time", null], ["Today", 1], ["7 days", 7], ["30 days", 30]].map(([label, last]) => el("button", { type: "button", class: "chip", "data-q": String(last), "aria-pressed": String(last ? range?.last === last : !range),
    onclick: () => onRange(last ? { last } : null, `[data-q="${last}"]`) }, label));
  const scroller = el("div", { class: "pl-scroll scroll" }, el("div", { class: "pl-grid" + (span ? " dim" : "") }, ...months, ...weekdays, ...cells));
  requestAnimationFrame(() => { scroller.scrollLeft = scroller.scrollWidth; });   // on a narrow screen the recent weeks are what shows
  return el("section", { class: "pl-card pl-cal", "aria-label": "Days payloads were sent" },
    el("div", { class: "row pl-calhead" }, toggle, what, el("span", { class: "grow" }), ...quick),
    scroller,
    el("div", { class: "row pl-legend" }, el("span", { class: "hint" }, `${words(range)} · ${count} payload(s). Shift-click for a range.`),
      el("span", { class: "grow" }), el("span", { class: "hint" }, "Less"), ...[0, 1, 2, 3, 4].map((l) => el("span", { class: `pl-key pl-cell l${l}` })), el("span", { class: "hint" }, "More")));
}
