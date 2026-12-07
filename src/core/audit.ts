import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

export interface AuditEvent {
  type: string;
  actor: "human" | "agent" | "system";
  [k: string]: unknown;
}

/**
 * Append-only JSON lines. Callers pass only non-secret facts; entries are redacted again by the caller's
 * own redaction before they get here. The server has no route that edits or deletes this file.
 */
export class AuditLog {
  private file: string;
  constructor(workspaceRoot: string) {
    this.file = join(workspaceRoot, "audit.log");
    mkdirSync(dirname(this.file), { recursive: true });
  }
  write(e: AuditEvent): void {
    appendFileSync(this.file, JSON.stringify({ at: new Date().toISOString(), ...e }) + "\n", "utf8");
  }
}
