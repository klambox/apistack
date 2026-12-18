#!/usr/bin/env node
// Fails when something that ships with apistack has a licence outside the permissive set. apistack is released under a permissive licence,
// and a copyleft dependency (GPL, LGPL, AGPL, ...) would put conditions on everyone who uses or redistributes it. Checked in CI, so a
// dependency added without looking at its licence is caught before it reaches main.
//
// What ships: every package package-lock.json installs outside the dev tree (the lock lists all platforms' native packages, not only this
// machine's), and the code bundled into web/vendor/codemirror.js, as listed in web/vendor/THIRD_PARTY_LICENSES.txt.
// Dev-only tools (TypeScript, vitest, esbuild for the editor bundle) are not distributed and are not checked.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ALLOWED = ["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "0BSD"];

/** An SPDX expression is fine when, read with OR as "either" and AND as "both", it can be met with allowed licences alone. */
export function allowed(expr, list = ALLOWED) {
  if (typeof expr !== "string" || !expr.trim()) return false;
  const e = expr.trim().replace(/^\((.*)\)$/, "$1");
  if (/\s+OR\s+/i.test(e)) return e.split(/\s+OR\s+/i).some((x) => allowed(x, list));
  if (/\s+AND\s+/i.test(e)) return e.split(/\s+AND\s+/i).every((x) => allowed(x, list));
  return list.includes(e);
}

/** The problems in a parsed package-lock.json (v2/v3) and the text of THIRD_PARTY_LICENSES.txt. Empty when all is well. */
export function licenceProblems(lock, thirdParty = "") {
  const out = [];
  for (const [path, p] of Object.entries(lock.packages ?? {})) {
    if (!path || p.dev === true || p.link === true) continue;   // the root, the dev tree, and workspace links
    const name = path.replace(/^.*node_modules\//, "");
    if (!allowed(p.license)) out.push(`${name}@${p.version ?? "?"}: ${p.license ?? "no licence in package-lock.json"}`);
  }
  for (const m of thirdParty.matchAll(/^==== (.+?) \((.+?)\) ====$/gm)) if (!allowed(m[2])) out.push(`web/vendor: ${m[1]}: ${m[2]}`);
  return out;
}

// Run when started as a script, not when a test imports it. By name: comparing paths trips over drive-letter case on Windows.
if (/check-licenses\.mjs$/.test(process.argv[1] ?? "")) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const vendor = readFileSync(join(root, "web", "vendor", "THIRD_PARTY_LICENSES.txt"), "utf8");
  const problems = licenceProblems(lock, vendor);
  const count = Object.keys(lock.packages ?? {}).filter((k) => k && !lock.packages[k].dev).length;
  if (problems.length) {
    console.error(`check-licenses: ${problems.length} package(s) outside ${ALLOWED.join(", ")}:\n  ${problems.join("\n  ")}\nPick another package, or ask before adding one with this licence.`);
    process.exit(1);
  }
  console.log(`check-licenses ok (${count} packages, ${[...vendor.matchAll(/^==== /gm)].length} bundled in web/vendor)`);
}
