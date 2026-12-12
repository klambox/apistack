/** The names of every saved payload, so the search box can find an endpoint by what is saved under it. Filled by the Payloads tab. */
let names = {};
export const setPayloadNames = (map) => { names = map ?? {}; };
export const payloadNames = (collection, endpoint) => (names[`${collection}/${endpoint}`] ?? []).join(" ");
