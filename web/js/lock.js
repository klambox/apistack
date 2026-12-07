import { api } from "./dom.js";
import { S } from "./state.js";

// Whether the encrypted token vault is waiting for its passphrase. The header shows a lock button while it is.
const subs = new Set();
export const onLock = (f) => subs.add(f);
export async function refreshLock() {
  try { const s = await api("/api/ui/settings"); S.storage = s.storage; subs.forEach((f) => f(s.storage.kind === "vault" && s.storage.locked)); } catch { /* server gone: the header already says so */ }
}
