import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "./atomic.js";
import { ENGINE_DIR } from "./releases.js";

const BEGIN = "<!-- apistack:begin", END = "<!-- apistack:end -->";

/**
 * Writes the managed block of a workspace's AGENTS.md. Text the person wrote outside the block is kept. With `onlyRefresh`
 * (an update, which nobody asked for) a file without the block, or no file at all, is left alone.
 */
export function writeAgents(dir: string, { onlyRefresh = false } = {}): string {
  const file = join(dir, "AGENTS.md");
  const block = readFileSync(join(ENGINE_DIR, "instructions", "workspace-agents.md"), "utf8").trim() + "\n";
  const cur = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  const a = cur?.indexOf(BEGIN) ?? -1, b = cur?.indexOf(END) ?? -1;
  const managed = a >= 0 && b > a;
  if (onlyRefresh && !managed) return file;
  const out = cur === undefined ? block : managed ? cur.slice(0, a) + block.trimEnd() + cur.slice(b + END.length) : cur.trimEnd() + "\n\n" + block;
  if (out !== cur) writeAtomic(file, out, "utf8");   // nothing to change means nothing for version control to see
  return file;
}
