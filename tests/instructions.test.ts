// The same facts are written in the code and in what an AI reads. A tool, a command or a file kind added in one place only fails here.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const bin = read("bin/apistack.mjs");
const all = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => m[1]);
const list = (re: RegExp) => all(bin.match(re)![1], /"([a-z-]+)"/g);

describe("instructions agree with the code", () => {
  it("lists every MCP tool in AGENTS.md and tools/README.md", () => {
    const tools = all(read("src/mcp/index.ts"), /registerTool\(\s*"([a-z_]+)"/g);
    expect(tools.length).toBeGreaterThan(15);
    for (const file of ["instructions/workspace-agents.md", "tools/README.md"]) {
      const text = read(file);
      expect({ file, missing: tools.filter((t) => !text.includes("`" + t + "`")) }).toEqual({ file, missing: [] });
    }
  });
  it("passes every read-only command of the CLI through the launcher", () => {
    const commands = all(read("src/cli/index.ts").match(/const HELP = `([\s\S]*?)\nWorkspace:/)![1], /^ {2}([a-z]+)/gm);
    expect(commands).toContain("recent");
    expect(commands.filter((c) => !list(/const CLI = new Set\(\[(.*?)\]\)/).includes(c))).toEqual([]);
  });
  it("names every file kind wherever the schema command is described", () => {
    const kinds = list(/const SCHEMAS = \[(.*?)\]/);
    expect(kinds).toContain("payload");
    const wanted = `<${kinds.join("|")}>`;
    for (const file of ["instructions/workspace-guide.md", "instructions/workspace-agents.md"]) expect({ file, has: read(file).includes(wanted) }).toEqual({ file, has: true });
  });
});

describe("each surface of the server calls only its own methods", () => {
  const server = read("src/server/index.ts");
  const agent = server.indexOf("// ---- agent surface ----"), ui = server.indexOf("// ---- UI surface ----");
  const calls = (text: string) => [...new Set(all(text, /\bservice\.([A-Za-z]+)\(/g))];
  it("agent routes never call a human method, UI routes never an agent one", () => {
    expect(agent).toBeGreaterThan(0);
    expect(ui).toBeGreaterThan(agent);
    expect(calls(server.slice(agent, ui)).filter((n) => n.startsWith("human"))).toEqual([]);
    expect(calls(server.slice(ui)).filter((n) => n.startsWith("agent"))).toEqual([]);
  });
});

it("tells an agent how to update, in the guide and in the notice", () => {
  const command = read("src/core/update-notice.ts").match(/UPDATE_COMMAND = "([^"]+)"/)![1];
  expect(read("instructions/workspace-guide.md")).toContain("`" + command + "`");
  expect(read("src/core/update-notice.ts")).toContain("needs \\`${UPDATE_COMMAND}\\`");
});
