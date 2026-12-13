import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { looksLikeSecret } from "../redact.js";
import { pending as pendingInbox } from "../inbox.js";
import { writeAtomic } from "../atomic.js";
import { SAFE_ID } from "./shared.js";
import type { Core } from "./core.js";

/** The queue between the person and the agent. */
export class Inbox {
  constructor(private core: Core) {}

  // ---------- inbox ----------
  agentInboxList(all = false) { const w = this.core.ws(); return all ? w.inbox : pendingInbox(w.inbox); }

  /** The human clears everything still open in the inbox in one go (new, seen and needs_human). Each item is closed as dismissed, with the same record as one by one. */
  /** `ids` limits it to the items the person was shown, so one that arrived meanwhile is not closed unread. */
  humanDismissAllInbox(ids?: string[]): { dismissed: number } {
    const open = pendingInbox(this.core.ws().inbox).filter((it) => !ids || ids.includes(it.id));
    for (const it of open) this.inboxResolve(it.id, "dismissed", "Dismissed by the human in the UI (dismiss all).", "human");
    this.core.audit.write({ type: "inbox_dismissed_all", actor: "human", count: open.length });
    return { dismissed: open.length };
  }


  inboxResolve(id: string, status: "seen" | "done" | "dismissed" | "needs_human", note: string, by: "ai" | "human" = "ai") {
    if (!SAFE_ID.test(id)) throw new Error("Invalid inbox id");
    const file = join(this.core.o.workspaceRoot, "inbox", `${id}.yaml`);
    if (!existsSync(file)) throw new Error(`No inbox item ${id}`);
    if (looksLikeSecret(note)) throw new Error("Note looks like it contains a credential; remove it.");
    const item = parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    item.status = status;
    if (status !== "seen") item.resolution = { at: new Date().toISOString(), by, note };
    writeAtomic(file, stringify(item), "utf8");
    this.core.audit.write({ type: "inbox_resolved", actor: by === "ai" ? "agent" : "human", id, status });
    return item;
  }
}
