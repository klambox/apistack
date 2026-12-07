import type { InboxItem } from "./types.js";

export function pending(items: InboxItem[]): InboxItem[] {
  return items.filter((i) => i.status === "new" || i.status === "seen" || i.status === "needs_human");
}
