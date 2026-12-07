#!/usr/bin/env node
// The one entry point: a web UI server, an MCP server for AI clients, a workspace initialiser and the read-only CLI.
// It runs the TypeScript sources through tsx (a runtime dependency), so a checkout works as soon as `npm ci` has run:
// there is no build step to forget after an update. That is also what lets a tool manager install and update it with git alone.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { register } from "tsx/esm/api";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
const src = (p) => pathToFileURL(join(ROOT, "src", p)).href;

const HELP = `apistack ${VERSION}: API docs and tests for AI agents and humans

  apistack [serve] [dir]          open the web UI for the workspace in dir (default: current folder)
        --port <n>                use this port (default: a stable port per workspace)
        --open                    open the browser
  apistack init [dir] [--name n]  create an empty workspace (default: current folder)
  apistack mcp                    MCP server on stdio for AI clients; set APISTACK_WORKSPACE
  apistack guide                  the working guide and rules for AI agents (what AGENTS.md points to)
  apistack schema <kind>          print a JSON Schema: workspace, collection, endpoint, flow, auth-profile, inbox-item
  apistack agents [dir]           write or refresh AGENTS.md in a workspace (your own text outside the block is kept)
  apistack collection create|rename ...   make a collection, or rename one with everything that belongs to it
  apistack import openapi <file|url> --collection <name> [--folders by-tag] [--overwrite] [--dry-run]
                                  draft endpoints from an OpenAPI 3.x document; big schemas go to schemas/ and are shared with $ref
  apistack schemas dedupe [--collection <name>] [--apply] [--include-verified] [--min-kb n]
                                  move big repeated schemas out of endpoint files into schemas/*.json (a dry run unless --apply)
  apistack <info|collections|endpoints|get|search|flows|inbox|gate> ...   read-only CLI, see: apistack info --help

A workspace is your data: keep it outside this repository. APISTACK_WORKSPACE works instead of dir.`;

const CLI = new Set(["info", "collections", "endpoints", "get", "search", "flows", "inbox", "gate"]);

function flag(args, name) {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const [, v] = args.splice(i, 2);
  return v;
}
function bool(args, name) {
  const i = args.indexOf(name);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
}

async function init(args) {
  const name = flag(args, "--name");
  const dir = resolve(args[0] ?? process.env.APISTACK_WORKSPACE ?? ".");
  if (existsSync(join(dir, "apistack.yaml"))) { console.error(`${dir} already holds a workspace (apistack.yaml). Nothing changed.`); return 2; }
  const title = name ?? (dir.split(/[\\/]/).filter(Boolean).pop() || "workspace");
  try { (await import(src("core/guard.ts"))).assertWorkspaceOutsideRepo(dir, ROOT); } catch (e) { console.error(e.message); return 2; }   // data must never land in this repository
  mkdirSync(dir, { recursive: true });
  for (const d of ["collections", "flows", "inbox"]) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, "apistack.yaml"), [
    "schema_version: 1",
    `name: ${JSON.stringify(title)}`,
    "environments:",
    '  - { id: dev, name: dev, color: teal, url: "http://localhost:3000" }',
    '  - { id: production, name: production, color: red, url: "https://api.example.com", production: true }',
    "",
  ].join("\n"), "utf8");
  writeAgents(dir);
  console.log(`Workspace created in ${dir} (with AGENTS.md for AI tools)\nNext: apistack serve "${dir}"  (set the real base URLs in Settings, then create a collection)`);
  return 0;
}

const BEGIN = "<!-- apistack:begin", END = "<!-- apistack:end -->";
const read = (...p) => readFileSync(join(ROOT, ...p), "utf8");

/** Writes the managed block of AGENTS.md. Text the person wrote outside the block is kept; an existing file without the block gets it appended. */
function writeAgents(dir) {
  const file = join(dir, "AGENTS.md");
  const block = read("instructions", "workspace-agents.md").trim() + "\n";
  let out = block;
  if (existsSync(file)) {
    const cur = readFileSync(file, "utf8");
    const a = cur.indexOf(BEGIN), b = cur.indexOf(END);
    out = a >= 0 && b > a ? cur.slice(0, a) + block.trimEnd() + cur.slice(b + END.length) : cur.trimEnd() + "\n\n" + block;
  }
  writeFileSync(file, out, "utf8");
  return file;
}

function agents(args) {
  const dir = resolve(args[0] ?? process.env.APISTACK_WORKSPACE ?? ".");
  if (!existsSync(join(dir, "apistack.yaml"))) { console.error(`No workspace in ${dir}.`); return 2; }
  console.log(`Wrote ${writeAgents(dir)}`);
  return 0;
}

const SCHEMAS = ["workspace", "collection", "endpoint", "flow", "auth-profile", "inbox-item"];
function schema(args) {
  const k = args[0];
  if (!SCHEMAS.includes(k)) { console.error(`Usage: apistack schema <${SCHEMAS.join("|")}>`); return 2; }
  process.stdout.write(read("schemas", `${k}.schema.json`));
  return 0;
}

function openBrowser(url) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return;   // headless: nothing to open
  try { spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref(); } catch { /* the URL is printed anyway */ }
}

async function serve(args) {
  const port = flag(args, "--port");
  const open = bool(args, "--open");
  const workspace = resolve(args[0] ?? process.env.APISTACK_WORKSPACE ?? ".");
  if (!existsSync(join(workspace, "apistack.yaml"))) {
    console.error(`No workspace in ${workspace}. Create one with: apistack init "${workspace}"`);
    return 2;
  }
  const { startServer } = await import(src("server/index.ts"));
  const r = await startServer({ workspace, port: port ? Number(port) : process.env.PORT ? Number(process.env.PORT) : "stable" });
  console.log(`apistack ${VERSION} on ${r.url}\nworkspace: ${workspace}\nStop with Ctrl+C.`);
  // Ctrl+C and a plain kill skip the server's own cleanup; exiting normally runs the "exit" handler that removes .apistack-server.json.
  for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => process.exit(0));
  if (open) openBrowser(r.url);
  return null;   // keep running
}

function workspaceArg(args) {
  const w = flag(args, "--workspace") ?? flag(args, "-w") ?? process.env.APISTACK_WORKSPACE ?? process.cwd();
  return resolve(w);
}

async function needWorkspace(dir) {
  if (!existsSync(join(dir, "apistack.yaml"))) { console.error(`No workspace in ${dir}. Pass --workspace <dir> or run it inside one.`); return false; }
  try { (await import(src("core/guard.ts"))).assertWorkspaceOutsideRepo(dir, ROOT); } catch (e) { console.error(e.message); return false; }
  return true;
}

async function schemasCmd(args) {
  if (args[0] !== "dedupe") { console.error("Usage: apistack schemas dedupe [--collection <name>] [--apply] [--include-verified] [--min-kb n]"); return 2; }
  const rest = args.slice(1);
  const dir = workspaceArg(rest);
  const collection = flag(rest, "--collection"), minKb = flag(rest, "--min-kb");
  const apply = bool(rest, "--apply"), includeVerified = bool(rest, "--include-verified");
  if (!(await needWorkspace(dir))) return 2;
  const { dedupe, formatDedupe } = await import(src("core/dedupe.ts"));
  try { console.log(formatDedupe(dedupe(dir, { collection, apply, includeVerified, minKb: minKb ? Number(minKb) : undefined }))); return 0; }
  catch (e) { console.error(e.message); return 1; }
}

async function collectionCmd(args) {
  const sub = args[0];
  const rest = args.slice(1);
  const dir = workspaceArg(rest);
  if (sub === "create") {
    const title = flag(rest, "--title"), basePath = flag(rest, "--base-path"), environment = flag(rest, "--environment");
    const loginFromImport = bool(rest, "--login-from-import");
    if (!rest[0]) { console.error(SUB_HELP.collection); return 2; }
    if (!(await needWorkspace(dir))) return 2;
    const { createCollection } = await import(src("core/collection-admin.ts"));
    try { const r = createCollection(dir, rest[0], { title, basePath, environment, loginFromImport }); console.log(`Created ${r.file}`); for (const n of r.notes) console.log("  note: " + n); return 0; }
    catch (e) { console.error(e.message); return 1; }
  }
  if (sub === "rename") {
    if (!rest[0] || !rest[1]) { console.error(SUB_HELP.collection); return 2; }
    if (!(await needWorkspace(dir))) return 2;
    const { renameCollection, formatRename } = await import(src("core/collection-admin.ts"));
    const { storeFor } = await import(src("server/index.ts"));
    const { loadSettings } = await import(src("core/config.ts"));
    try { console.log(formatRename(await renameCollection(dir, rest[0], rest[1], storeFor(loadSettings().token_store)))); return 0; }
    catch (e) { console.error(e.message); return 1; }
  }
  console.error(SUB_HELP.collection);
  return 2;
}

/** The spec is only read: a file, or one GET of a URL with nothing attached to it. No credentials, no API under test is called. */
async function importCmd(args) {
  if (args[0] !== "openapi") { console.error("Usage: apistack import openapi <file|url> --collection <name> [--folders by-tag] [--overwrite] [--dry-run]"); return 2; }
  const rest = args.slice(1);
  const dir = workspaceArg(rest);
  const collection = flag(rest, "--collection"), folders = flag(rest, "--folders");
  const overwrite = bool(rest, "--overwrite"), dryRun = bool(rest, "--dry-run");
  const input = rest[0];
  if (!input || !collection) { console.error("Usage: apistack import openapi <file|url> --collection <name> [--folders by-tag] [--overwrite] [--dry-run]"); return 2; }
  if (folders && folders !== "by-tag") { console.error('--folders only knows "by-tag".'); return 2; }
  if (!(await needWorkspace(dir))) return 2;
  let text, sourceName;
  if (/^https?:\/\//i.test(input)) {
    const u = new URL(input);
    const res = await fetch(u, { signal: AbortSignal.timeout(20000), redirect: "follow" });
    if (!res.ok) { console.error(`Could not fetch the document: HTTP ${res.status}`); return 1; }
    text = await res.text();
    if (text.length > 20 * 1024 * 1024) { console.error("The document is over 20 MB."); return 1; }
    sourceName = u.pathname.split("/").filter(Boolean).pop() || "openapi.json";
  } else {
    const f = resolve(input);
    if (!existsSync(f)) { console.error(`No such file: ${f}`); return 1; }
    text = readFileSync(f, "utf8"); sourceName = f;
  }
  const { importOpenapi, formatImport } = await import(src("core/openapi.ts"));
  try { console.log(formatImport(importOpenapi(dir, text, { collection, byTag: folders === "by-tag", overwrite, dryRun, sourceName }), dryRun)); return 0; }
  catch (e) { console.error(e.message); return 1; }
}

/** `apistack <command> --help` prints that command's usage instead of treating --help as a folder name. */
const SUB_HELP = {
  init: "apistack init [dir] [--name <title>]\n  Create an empty workspace in dir (default: the current folder). Refuses a folder inside this repository.",
  serve: "apistack serve [dir] [--port <n>] [--open]\n  Open the web UI for the workspace in dir (default: the current folder).",
  mcp: "apistack mcp [--workspace <dir>]\n  MCP server on stdio for AI clients. Set APISTACK_WORKSPACE, or pass --workspace.",
  guide: "apistack guide\n  Print the working guide and the rules for AI agents.",
  schema: "apistack schema <workspace|collection|endpoint|flow|auth-profile|inbox-item>\n  Print the JSON Schema of a file kind.",
  agents: "apistack agents [dir]\n  Write or refresh the apistack block of AGENTS.md in a workspace. Your own text outside the block is kept.",
  schemas: "apistack schemas dedupe [--collection <name>] [--apply] [--include-verified] [--min-kb n] [--workspace <dir>]\n  Move big repeated schemas out of endpoint files into schemas/*.json. A dry run unless --apply.",
  import: "apistack import openapi <file|url> --collection <name> [--folders by-tag] [--overwrite] [--dry-run] [--workspace <dir>]\n  Draft endpoints from an OpenAPI 3.x document.",
  collection: "apistack collection create <name> [--title t] [--base-path /api/v4] [--environment <id>] [--workspace <dir>]\napistack collection rename <old> <new> [--workspace <dir>]\n  Create a collection, or rename one (folder, runs, approvals, flows, saved logins and the rest follow).",
};

async function main(argv) {
  const args = [...argv];
  const cmd = args[0];
  if (cmd === "--version" || cmd === "-v") { console.log(VERSION); return 0; }
  if (cmd === "--help" || cmd === "-h" || cmd === "help") { console.log(HELP); return 0; }
  if (cmd && SUB_HELP[cmd] && (args.includes("--help") || args.includes("-h"))) { console.log(SUB_HELP[cmd]); return 0; }
  register();
  if (cmd === "init") return await init(args.slice(1));
  if (cmd === "guide") { process.stdout.write(read("instructions", "workspace-guide.md") + "\n---\n\n" + read("instructions", "agent.md")); return 0; }
  if (cmd === "schema") return schema(args.slice(1));
  if (cmd === "agents") return agents(args.slice(1));
  if (cmd === "schemas") return schemasCmd(args.slice(1));
  if (cmd === "import") return importCmd(args.slice(1));
  if (cmd === "collection") return collectionCmd(args.slice(1));
  if (cmd === "mcp") {
    const w = flag(args, "--workspace");
    if (w) process.env.APISTACK_WORKSPACE = resolve(w);
    await import(src("mcp/index.ts"));
    return null;
  }
  if (cmd && CLI.has(cmd)) {
    // Like serve, the read-only CLI defaults to the current folder.
    if (!args.some((a) => a === "--workspace" || a === "-w") && !process.env.APISTACK_WORKSPACE) args.push("--workspace", process.cwd());
    process.argv = [process.argv[0], join(ROOT, "bin", "apistack.mjs"), ...args];
    await import(src("cli/index.ts"));
    return null;
  }
  return serve(cmd === "serve" ? args.slice(1) : args);
}

main(process.argv.slice(2)).then((code) => { if (code !== null) process.exitCode = code; }, (e) => { console.error(e?.message ?? e); process.exitCode = 1; });
