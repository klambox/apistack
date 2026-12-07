import type { ChatApprovalInfo } from "../core/service.js";

/**
 * Asking the person in the chat. The dialog is the MCP client's own (elicitation), so the answer goes from the person to the client to this server
 * without passing through the model. Everything in it is built here from what the apistack server recorded about the request; the agent's own text
 * never goes in. The URL and the field names do contain values the agent chose, so they are cleaned, capped and labelled.
 */
const clean = (s: unknown, max: number): string => {
  const t = String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
};

export interface PendingOutcome { approval_id: string; reason: string; summary: { method: string; url: string; production: boolean }; chat: ChatApprovalInfo }

export function promptText(o: PendingOutcome): string {
  const c = o.chat;
  const flags = [o.summary.production ? "PRODUCTION" : "", c.safety === "destructive" ? "DESTRUCTIVE" : "", c.safety === "write" ? "WRITES DATA" : ""].filter(Boolean);
  const fields = c.body_fields.map((f) => clean(f, 40));
  return [
    "apistack: an AI agent wants to send this request. Approve it?",
    flags.length ? `⚠ ${flags.join(" · ")}` : "",
    `Request: ${clean(o.summary.method, 10)} ${clean(o.summary.url, 220)}`,
    `Endpoint: ${clean(c.collection, 60)}/${clean(c.endpoint, 80)} · environment: ${clean(c.env, 40)} · safety: ${clean(c.safety, 20)}`,
    `Why you are asked: ${clean(o.reason, 160)}`,
    `Body: ${fields.length ? "fields " + fields.slice(0, 12).join(", ") + (fields.length > 12 ? ` and ${fields.length - 12} more` : "") : "none"}`,
    `Reference: ${clean(c.snapshot_hash, 64).slice(0, 8)} (the approval is for exactly this request; if anything changes it is refused)`,
  ].filter(Boolean).join("\n");
}

export const promptSchema = {
  type: "object" as const,
  properties: { decision: { type: "string" as const, title: "Decision", description: "Nothing is sent unless you choose approve.", enum: ["approve", "deny"], enumNames: ["Approve and send", "Deny"] } },
  required: ["decision"],
};

/** Only an accept with an explicit "approve" counts as approval; an explicit decline or "deny" is a denial; anything else (cancel, timeout, junk) is no answer. */
export function readAnswer(r: { action?: unknown; content?: unknown } | undefined): "approve" | "deny" | "none" {
  if (!r) return "none";
  if (r.action === "decline") return "deny";
  if (r.action !== "accept") return "none";
  const d = (r.content as { decision?: unknown } | undefined)?.decision;
  return d === "approve" ? "approve" : d === "deny" ? "deny" : "none";
}

/** A loop of request_run calls must not bury the person in dialogs: past the cap the request simply waits for the UI. */
export class PromptLimiter {
  private at: number[] = [];
  constructor(private max = 5, private windowMs = 60_000) {}
  take(now = Date.now()): boolean {
    this.at = this.at.filter((t) => now - t < this.windowMs);
    if (this.at.length >= this.max) return false;
    this.at.push(now);
    return true;
  }
}

/** One dialog at a time. */
export class Serial {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.tail.then(fn, fn);
    this.tail = p.catch(() => undefined);
    return p;
  }
}
