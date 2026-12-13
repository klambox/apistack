/**
 * What the tree needs to know about every endpoint's payloads once a search or a range of days narrows them: the numbers then say how
 * many are left, not how many there are. Filled by the Payloads tab.
 */
import { accentFold } from "./dom.js";
import { S } from "./state.js";
import { filterChips, numberSought } from "./payload-days.js";

let index = null;      // "collection/endpoint" -> [{ name, content, uses }]; null until the tab has read it
let range = null, types = [];
export const setPayloadIndex = (map) => { index = map; };
export const setPayloadFilter = (r, t) => { range = r ?? null; types = t ?? []; };
const chipsOf = (collection, endpoint) => index?.[`${collection}/${endpoint}`] ?? [];

/** Whether an endpoint's payloads make it a match: by number for "#42", otherwise by any of their names. */
export function payloadHit(collection, endpoint, term) {
  const number = numberSought(term);
  return number === null ? accentFold(chipsOf(collection, endpoint).map((x) => x.name).join(" ")).includes(term) : chipsOf(collection, endpoint).some((x) => x.number === number);
}

/** The words a search matches an endpoint by. An endpoint found by them keeps all its payloads; otherwise only those whose name matches. */
export const endpointText = (c, e) => accentFold(`${c.name} ${c.title ?? ""} ${e.id} ${e.folder ?? ""} ${e.method} ${e.path} ${e.summary ?? ""} ${(e.tags ?? []).join(" ")}`);
export const searchTerm = () => accentFold(S.q.trim());

/** The number on an endpoint's row. */
export function shownCount(c, e) {
  const term = searchTerm();
  if (!index || (!term && !range && !types.length)) return e.payloads ?? 0;
  return filterChips(index[`${c.name}/${e.id}`] ?? [], { range, types, term, fold: accentFold, endpointHit: () => endpointText(c, e).includes(term) }).length;
}
