#!/usr/bin/env node
import { parseArgs } from "node:util";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lastLoadStats } from "../core/filecache.js";
import { loadWorkspace } from "../core/workspace.js";
import { assertWorkspaceOutsideRepo } from "../core/guard.js";
import { search } from "../core/search.js";
import { endpointCard } from "../core/card.js";
import { pending } from "../core/inbox.js";
import { recentChanges } from "../core/recent.js";
import { payloadProblems } from "../core/payloads.js";
import { decide } from "../core/gate.js";
import { toolVersion, compareVersions } from "../core/releases.js";
import { lastVersion, olderThanWorkspace } from "../core/update-notice.js";

const ENGINE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const HELP = `apistack <command> [--workspace <dir>] [--json]

  info                         workspace summary and validation problems
  collections                  list collections
  endpoints [collection]       list endpoints (or --collection <name>)
  get <collection>/<id>        endpoint card
  search <words...>            find endpoints (--collection <name> narrows it)
  flows                        list flows
  inbox                        items waiting for the agent
  recent [<since>]             what changed lately and who changed it (default: 7 days)
  gate <collection>/<id> [--env <name>]   would a run need approval?

Workspace: --workspace <dir> or APISTACK_WORKSPACE.`;

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      workspace: { type: "string", short: "w" },
      env: { type: "string" },
      collection: { type: "string" },
      json: { type: "boolean" },
      timing: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [cmd, ...rest] = positionals;
  if (values.help || !cmd) {
    console.log(HELP);
    return cmd || values.help ? 0 : 1;
  }
  const dir = values.workspace ?? process.env.APISTACK_WORKSPACE;
  if (!dir) {
    console.error("No workspace. Pass --workspace <dir> or set APISTACK_WORKSPACE.");
    return 2;
  }
  assertWorkspaceOutsideRepo(dir, ENGINE_ROOT);
  const ws = loadWorkspace(dir);
  const out = (human: string, data: unknown) => console.log(values.json ? JSON.stringify(data, null, 2) : human);

  switch (cmd) {
    case "info": {
      const problems = [...ws.problems, ...payloadProblems(dir)];
      const last = lastVersion(dir);   // read only: the server records it and tells the inbox
      const updated = compareVersions(last, toolVersion()) < 0 ? `UPDATED since ${last} (now ${toolVersion()}): run \`apistack release-notes --since ${last}\`` : olderThanWorkspace(dir);
      out(
        [
          updated,
          `${ws.meta.name}: ${ws.collections.length} collection(s), ${ws.collections.reduce((n, c) => n + c.endpoints.length, 0)} endpoint(s), ${ws.flows.length} flow(s), ${pending(ws.inbox).length} inbox item(s) waiting`,
          `environments: ${ws.meta.environments.map((e) => e.name + (e.production ? " (production)" : "")).join(", ")}`,
          problems.length ? `PROBLEMS:\n${problems.map((p) => "  - " + p).join("\n")}` : "no validation problems",
          ws.warnings.length ? `WARNINGS (not errors):\n${ws.warnings.map((p) => "  - " + p).join("\n")}` : "",
          values.timing ? `timing: loaded in ${Math.round(lastLoadStats.ms)} ms, ${lastLoadStats.files} files looked at, ${lastLoadStats.parsed} parsed, ${lastLoadStats.reread} re-read for a hash check, ${lastLoadStats.resolved} endpoints with $refs resolved, endpoint files ${Math.round(lastLoadStats.endpointBytes / 1024)} KB` : "",
        ].filter(Boolean).join("\n"),
        { name: ws.meta.name, problems, warnings: ws.warnings, ...(values.timing ? { timing: lastLoadStats } : {}) },
      );
      return problems.length ? 1 : 0;
    }
    case "collections":
      out(ws.collections.map((c) => `${c.meta.name}  (${c.endpoints.length} endpoints)  ${c.meta.title ? c.meta.title + "  " : ""}${c.meta.description ?? ""}`).join("\n"), ws.collections.map((c) => c.meta));
      return 0;
    case "endpoints": {
      const want = values.collection ?? rest[0];
      if (want && !ws.collections.some((c) => c.meta.name === want)) { console.error(`No collection "${want}" (have: ${ws.collections.map((c) => c.meta.name).join(", ") || "none"}).`); return 1; }
      const list = ws.collections.filter((c) => { const want = values.collection ?? rest[0]; return !want || c.meta.name === want; }).flatMap((c) => c.endpoints.map((e) => ({ c: c.meta.name, e, folder: c.folders[e.id] ?? "" })));
      out(list.map(({ c, e, folder }) => `${c}/${e.id}  ${e.method} ${e.path}  [${e.status ?? "draft"}]${folder ? `  folder: ${folder}` : ""}`).join("\n"), list);
      return 0;
    }
    case "get": {
      const [cn, id] = (rest[0] ?? "").split("/");
      const e = ws.collections.find((c) => c.meta.name === cn)?.endpoints.find((x) => x.id === id);
      if (!e) {
        console.error(`Not found: ${rest[0]}`);
        return 1;
      }
      out(endpointCard(cn, e), e);
      return 0;
    }
    case "search": {
      const hits = search(ws, rest.join(" ")).filter((h) => !values.collection || h.collection === values.collection);
      out(hits.map((h) => `${h.collection}/${h.endpoint.id}  ${h.endpoint.method} ${h.endpoint.path}  ${h.endpoint.summary ?? ""}`).join("\n") || "no match", hits);
      return 0;
    }
    case "flows":
      out(ws.flows.map((f) => `${f.id}  ${f.steps.length} steps  [${f.status ?? "draft"}]  ${f.name ?? ""}`).join("\n"), ws.flows);
      return 0;
    case "inbox": {
      const items = pending(ws.inbox);
      out(items.map((i) => `${i.id}  ${i.kind}/${i.type}  ${i.status}  ${i.message ?? ""}`).join("\n") || "inbox is empty", items);
      return 0;
    }
    case "recent": {
      const r = recentChanges(dir, { since: rest[0] });
      out(r.changes.map((c) => `${c.at}  ${c.kind} ${c.action}  ${[c.collection, c.endpoint ?? c.id].filter(Boolean).join("/")}${c.name ? ` "${c.name}"` : ""}  by ${c.by}`).join("\n") || `nothing changed since ${r.since}`, r);
      return 0;
    }
    case "gate": {
      const [cn, id] = (rest[0] ?? "").split("/");
      const e = ws.collections.find((c) => c.meta.name === cn)?.endpoints.find((x) => x.id === id);
      const env = ws.meta.environments.find((x) => x.name === (values.env ?? ws.meta.environments[0].name));
      if (!e || !env) {
        console.error("Unknown endpoint or environment.");
        return 1;
      }
      const d = decide(e, env);
      out(`${env.name}: ${d.allowed ? (d.needsApproval ? "needs human approval" : "no approval needed") : "agent may not run this"} (${d.reason})`, d);
      return 0;
    }
    default:
      console.error(`Unknown command: ${cmd}\n\n${HELP}`);
      return 1;
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 2;
}
