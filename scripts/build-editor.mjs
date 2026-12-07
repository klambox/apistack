// Bundles CodeMirror once into web/vendor/codemirror.js so the UI needs no CDN and no build step at run time.
// The bundle contains third-party code, so the licence text of every package that went in is written next to it.
import { build } from "esbuild";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const result = await build({
  entryPoints: [join(root, "web/vendor/src/editor-entry.js")],
  outfile: join(root, "web/vendor/codemirror.js"),
  bundle: true, minify: true, format: "iife", target: "es2022", legalComments: "none", metafile: true,
});

const dirs = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(join(root, input).replaceAll("\\", "/"));
  if (m) dirs.add(m[1]);
}
const parts = [];
for (const dir of [...dirs].sort()) {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const file = readdirSync(dir).find((n) => /^licen[cs]e/i.test(n));
  parts.push(`==== ${pkg.name}@${pkg.version} (${pkg.license ?? "see file"}) ====\n${file ? readFileSync(join(dir, file), "utf8").trim() : "(no licence file shipped in the package)"}\n`);
}
writeFileSync(join(root, "web/vendor/THIRD_PARTY_LICENSES.txt"), "Third-party code bundled into codemirror.js\n\n" + parts.join("\n"), "utf8");
console.log(`built web/vendor/codemirror.js with ${dirs.size} packages`);
