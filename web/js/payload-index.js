/**
 * What the tree needs to know about every endpoint's payloads once a search or a range of days narrows them: the numbers then say how
 * many are left, not how many there are. Filled by the Payloads tab.
 */
import { accentFold } from "./dom.js";
import { S } from "./state.js";
import { filterChips } from "./payload-days.js";

let index = null;      // "collection/endpoint" -> [{ name, content, uses }]; null until the tab has read it
let range = null;
export const setPayloadIndex = (map) => { index = map; };
export const setPayloadRange = (r) => { range = r ?? null; };
export const payloadNames = (collection, endpoint) => (index?.[`${collection}/${endpoint}`] ?? []).map((x) => x.name).join(" ");

/** The words a search matches an endpoint by. An endpoint found by them keeps all its payloads; otherwise only those whose name matches. */
export const endpointText = (c, e) => accentFold(`${c.name} ${c.title ?? ""} ${e.id} ${e.folder ?? ""} ${e.method} ${e.path} ${e.summary ?? ""} ${(e.tags ?? []).join(" ")}`);
export const searchTerm = () => accentFold(S.q.trim());

/** The number on an endpoint's row. */
export function shownCount(c, e) {
  const term = searchTerm();
  if (!index || (!term && !range)) return e.payloads ?? 0;
  return filterChips(index[`${c.name}/${e.id}`] ?? [], { range, term, fold: accentFold, endpointHit: () => endpointText(c, e).includes(term) }).length;
}
