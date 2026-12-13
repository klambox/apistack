/**
 * The parts of the Payloads tab that need no page: which day a time falls on for the person looking, which payloads a range of days
 * lets through, and which line a pinned watch is on. Pure, so they are tested without a browser.
 */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];   // the locales write "Sept"
const pad = (n) => String(n).padStart(2, "0");

/** "YYYY-MM-DD" in the person's own time zone: times are recorded in UTC. */
export const dayOf = (at) => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const shift = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
export const parseDay = (day) => { const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d); };
/** "12 Dec", the one way a date is written in this tab. */
export const shortDate = (d) => `${d.getDate()} ${MONTHS[d.getMonth()]}`;
export const monthName = (d) => MONTHS[d.getMonth()];

/** A range is { last: n } (it follows today) or { from, to }; this is its first and last day, or null for all time. */
export const spanOf = (range, now = new Date()) => (!range ? null : range.last ? [dayOf(shift(now, 1 - range.last)), dayOf(now)] : [range.from, range.to]);

/** Day -> the contents sent that day. A saved chip and its history chip are one content, counted once. */
export function usedDays(chips) {
  const days = new Map();
  for (const it of chips) for (const at of it.uses ?? []) { const d = dayOf(at); (days.get(d) ?? days.set(d, new Set()).get(d)).add(it.content); }
  return days;
}

/** The chips a range lets through: every chip of a content that was sent on a day in it. */
export function inRange(chips, range, now = new Date()) {
  const span = spanOf(range, now);
  if (!span) return chips;
  const hit = new Set();
  for (const it of chips) if ((it.uses ?? []).some((at) => { const d = dayOf(at); return d >= span[0] && d <= span[1]; })) hit.add(it.content);
  return chips.filter((it) => hit.has(it.content));
}

/** "#42" in the search box means that payload and no other: not #420, and not a name that holds the text. */
export const numberSought = (term) => { const m = /^#(\d+)$/.exec(term); return m ? Number(m[1]) : null; };

/** What a chip counts as: a saved payload marked as the example is an example. */
export const kindOf = (it) => (it.example ? "example" : it.kind);

/**
 * The chips left after the range of days, the kinds chosen and the search. `term` is already folded; `endpointHit` says whether the search matched the
 * chip's endpoint itself, which keeps the chip whatever its name is.
 */
export function filterChips(chips, { range, types, term = "", fold, endpointHit, now }) {
  const days = inRange(chips, range, now);
  const kept = types?.length ? days.filter((it) => types.includes(kindOf(it))) : days;
  if (!term) return kept;
  const number = numberSought(term);
  return kept.filter((it) => (number === null ? endpointHit(it) || fold(it.name ?? "").includes(term) : it.number === number));
}

/** Whether a field takes a watched one by its name: the same name, or `orderId` for the `id` an orders endpoint returns. */
export function nameFits(name, endpoint, key) {
  if (!name || !key) return false;
  return name === key || (name === "id" && /Id$/.test(key) && endpoint.toLowerCase().includes(key.slice(0, -2).toLowerCase()));
}

/**
 * The line of the first pinned watch a request's text holds, by field name only: a value alone says nothing (a quantity of 1 is not the
 * id 1). `pins` is [{ name, endpoint }] in the order to try them.
 */
export function pinHit(text, pins) {
  const rows = text.split("\n");
  const keys = rows.map((r) => /^\s*"((?:\\.|[^"\\])*)"\s*:/.exec(r)?.[1]);
  for (const { name, endpoint } of pins) {
    // the field of that very name wins over one that only ends in Id
    let i = keys.indexOf(name);
    if (i < 0) i = keys.findIndex((k) => nameFits(name, endpoint, k));
    if (i >= 0) return { line: i, text: rows[i].trim().replace(/,$/, "") };
  }
  return null;
}
