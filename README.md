# apistack

API documentation and testing as plain files, for AI agents and humans working on the same API.

- Endpoints, flows and login profiles are YAML files with JSON Schema contracts, one file each, easy to search, read and review in git.
- A local web UI lets a person manage collections, edit and try endpoints in a JSON editor, and hand work to an agent through an inbox.
- A Payloads tab keeps the requests of each endpoint: the ones you save and what every run sent, searched by day in a calendar and grouped by date, type or status. Each has a number (`#42`) you can give your AI, and Save as in API Docs keeps a request without sending it.
- What an endpoint really returned is kept apart from what it is documented to return. You promote the learned fields into the contract piece by piece.
- A human approval gate sits between an agent and your API. An agent can request a run; it can never log in or approve its own request, and the tool never hands it a login token or password. What a run sends, and what you save as a payload, is kept as written in your workspace files (`history/`, which is left out of git, and `payloads/`). Passwords typed into a request are in there, and an agent that can read your files can read them, so put no secret in a request that it should not see.
- Works with any AI tool that can start a local MCP server (for example Cursor, Cline, Continue, Zed), and with any agent that can read files and call the CLI.

Status: 1.0, ready for basic API testing. Documentation, the run and approval flow, saved payloads and history, the UI, an MCP server, a read-only CLI and OpenAPI import are built. Flows as tests and a JMeter export are not built yet.

## Install and update

Needs Node 22 or newer and git. The easiest way is [klambox](https://github.com/klambox/klam), which installs, runs and updates the tool from this repository:

```bash
npx klambox apistack init ~/api-workspace      # create an empty workspace
npx klambox apistack ~/api-workspace --open    # start the UI
npx klambox apistack update                    # update to the latest version
```

If your klambox registry does not list it yet, register it once with `npx klambox add apistack klambox/apistack`. After `npm i -g klambox` you can type `klam apistack ...` instead. The first run clones the repository and installs its dependencies; there is no build step, so an update is a `git pull` plus `npm ci` when the lockfile changed. Stop `apistack serve` and close the MCP server in your AI tool before you update, then start them again.

Without klambox:

```bash
git clone https://github.com/klambox/apistack
cd apistack && npm ci
node bin/apistack.mjs init ~/api-workspace
node bin/apistack.mjs ~/api-workspace --open
```

## Use it

```text
apistack [serve] [dir]          open the web UI for the workspace in dir (default: the current folder)
      --port <n>                use this port (default: a stable port per workspace, so the browser keeps its state)
      --open                    open the browser
apistack init [dir] [--name n]  create an empty workspace
apistack mcp                    MCP server on stdio for AI clients
apistack guide | schema <kind> | agents [dir]
                                the guide for AI agents, a file kind's JSON Schema, refresh AGENTS.md
apistack info | collections | endpoints | get <collection>/<id> | search <words> | flows | inbox | gate <collection>/<id>
                                read-only CLI, add --json for machine output
```

`APISTACK_WORKSPACE` can replace the folder argument everywhere.

A **workspace** is a folder with an `apistack.yaml`, `collections/`, `flows/` and `inbox/`. It is your data: keep it in its own repository, outside this one (the tool refuses a folder inside it). `feedback/` holds notes about the tool that your AI writes when you ask; ignore it too if they should not be committed. Keep `.apistack-version.json` with the workspace (it records the last version, so an update is announced once). Add `.apistack-server.json`, `audit.log`, `runs/`, `approvals/`, `observed/`, `.trash/` and `*.tmp` to that repository's `.gitignore`; they are runtime files.

`samples/petstore-workspace` is a small public workspace to read or point the tool at.

## Hand a workspace to an AI

`apistack init` writes an `AGENTS.md` into the workspace (the file Cursor, Codex and many other agents read automatically; for tools that look for another name, point them at it). It says what the tool is, to run `apistack guide` and `apistack info` first, where files live, and the rules that never bend. On a new machine or with a new AI, open the AI in the workspace folder and ask it to start working; it needs nothing else. After updating the tool, `apistack agents` refreshes the block in an existing workspace.

## Connect an AI tool (MCP)

Start the UI for a workspace, then register the MCP server in your AI tool. The MCP process finds the running UI server through `<workspace>/.apistack-server.json` (or `APISTACK_URL`). Most tools take a config like this:

```json
{
  "mcpServers": {
    "apistack": {
      "command": "npx",
      "args": ["-y", "klambox", "apistack", "mcp"],
      "env": { "APISTACK_WORKSPACE": "/path/to/your/workspace" }
    }
  }
}
```

Run `npx klambox apistack --help` once first so the install output does not land on the MCP channel. Without klambox use `"command": "node", "args": ["/path/to/apistack/bin/apistack.mjs", "mcp"]`.

The server hands the agent its working rules when it connects (they are also in [instructions/agent.md](instructions/agent.md)). Tools: search and read endpoints, read learned schemas, read variables, the inbox, and `request_run`. See [tools/README.md](tools/README.md). A tool that cannot start a local MCP server (some hosted chat apps accept only remote servers) can read the workspace files directly and use the CLI; it still cannot run requests without a human.

## The approval gate

Every endpoint has `requires_human`, and every environment can be marked `production`. Agent runs of such endpoints, and every agent run against production, wait in the UI until a person approves the exact request they were shown. Logging in, approving and setting a credential exist only on the UI side of the server, which is protected by a per-session token and listens on loopback only. Tokens are kept in your system keychain, an encrypted vault file, or memory, your choice in Settings. Collections that log in at the same address can share one login, if each of them opts in (off by default). Results shown to an agent are redacted.

Variables (values you reuse in payloads, including generated GUIDs, random values and timestamps) are readable by the agent. Do not put secrets in them.

## Versions

The version is in `package.json` and printed by `apistack --version`; changes are listed in [CHANGELOG.md](CHANGELOG.md). klambox follows the `main` branch, so `update` fetches the latest commit, and releases are tagged `vX.Y.Z`.

## Per-user settings

Appearance (default theme: Neon), watched response values and variables are saved per user, outside the workspace and outside this repository, so they survive updates: `~/.config/apistack` on macOS and Linux, `%APPDATA%\apistack` on Windows. `APISTACK_CONFIG_DIR` moves that folder.

## Layout

```text
bin/         the launcher (serve, init, mcp, CLI)
src/core     model, validation, search, approval gate decision, runner, secret store
src/server   local server: runner, approval queue, secrets, UI API
src/mcp      MCP server (a thin client of the server)
src/cli      read-only command line
web/         the UI: plain ES modules; web/vendor holds a prebuilt CodeMirror (npm run build:editor)
schemas/     JSON Schemas for every workspace file
instructions/ the working contract for AI agents
samples/     a public sample workspace
```

## Develop

```bash
npm ci
npm test
npm run typecheck
npm run build        # type-checks and emits dist/; the launcher itself runs from src via tsx
npm run check-public # scans tracked files for private terms (built-in checks; add your own denylist)
```

Runs on macOS, Windows and Linux. The CI matrix covers all three.

## License

MIT, see [LICENSE](LICENSE). Copyright 2026 KLAM. Versions up to 1.0.6 were released under Apache-2.0.

The web editor bundles CodeMirror and its dependencies (MIT): their notices are in [web/vendor/THIRD_PARTY_LICENSES.txt](web/vendor/THIRD_PARTY_LICENSES.txt).
