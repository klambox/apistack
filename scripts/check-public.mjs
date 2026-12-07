#!/usr/bin/env node
// Guards the "this repository is public" rule: no names of real projects, teams, companies or people,
// and no personal machine paths. The denylist is NOT in the repo (it would itself leak the names).
//
// Denylist location, first found wins:
//   $APISTACK_DENYLIST, then ~/.config/apistack/denylist.txt (macOS/Linux), %APPDATA%\apistack\denylist.txt (Windows).
// One term per line, case-insensitive, lines starting with # are ignored.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

// fileURLToPath decodes %20 and drive letters; a raw URL.pathname breaks on folders with spaces.
const root = fileURLToPath(new URL("..", import.meta.url));

function denylistPath() {
  const c = [process.env.APISTACK_DENYLIST, join(homedir(), ".config", "apistack", "denylist.txt"), process.env.APPDATA && join(process.env.APPDATA, "apistack", "denylist.txt")];
  return c.find((p) => p && existsSync(p));
}

const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

// Patterns that need no denylist: personal machine paths.
const builtin = [
  { re: /\/Users\/(?!<|\$|\{|example|you\b|name\b|me\b)[A-Za-z0-9._-]+\//, why: "macOS home path" },
  { re: /\/home\/(?!<|\$|\{|example|you\b|name\b|me\b|runner\b)[A-Za-z0-9._-]+\//, why: "Linux home path" },
  { re: /[A-Za-z]:\\Users\\(?!<|example|you\b|name\b)[A-Za-z0-9._-]+\\/, why: "Windows home path" },
];

const problems = [];
const dl = denylistPath();
const terms = dl ? readFileSync(dl, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : [];
if (!dl) console.warn("check-public: no denylist found. Only built-in checks run. Create one outside the repo (see script header).");

const files = git("ls-files", "-z").split("\0").filter(Boolean).filter((f) => !f.startsWith("node_modules/") && f !== "package-lock.json" && f !== "scripts/check-public.mjs");
const scan = (label, text) => {
  const lower = text.toLowerCase();
  for (const t of terms) if (lower.includes(t.toLowerCase())) problems.push(`${label}: contains a denylisted term`); // never print the term itself
  for (const b of builtin) if (b.re.test(text)) problems.push(`${label}: ${b.why}`);
};
for (const f of files) {
  let text;
  try { text = readFileSync(join(root, f), "utf8"); } catch { continue; }
  if (text.includes("\0")) continue;
  scan(f, text);
  scan(`path ${f}`, f);
}
// History and metadata: messages, author lines, branch names.
try {
  scan("commit history", git("log", "--all", "--format=%an <%ae>%n%cn <%ce>%n%B"));
  scan("branch names", git("branch", "-a"));
} catch { /* no commits yet */ }

if (problems.length) {
  console.error("check-public FAILED:\n" + [...new Set(problems)].map((p) => "  - " + p).join("\n"));
  process.exit(1);
}
console.log(`check-public ok (${files.length} files, ${terms.length} denylist terms)`);
