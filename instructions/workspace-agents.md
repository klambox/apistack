<!-- apistack:begin (managed by apistack; `apistack agents` refreshes this block, edit outside it) -->
# apistack workspace

This folder is an apistack workspace: API documentation and tests as plain files, shared between a human and an AI. If you are an AI agent, read this first.

`apistack` below means `npx klambox apistack` (or the `apistack` command if it is on the PATH). Run it in this folder.

## Start of every session

`apistack guide` prints the full working guide and the rules. Read all of it once per session and follow its "Every session" steps: info, inbox, what changed lately (`apistack recent`), the work, then info and inbox again. A `tool.updated` item in the inbox means apistack changed: do what it lists.

## Where things are

- `apistack.yaml` environments; `collections/<name>/collection.yaml` and `collections/<name>/endpoints/[folder/]<id>.yaml` the API (folders only group endpoints; `<name>` is the fixed folder and key, `title` in collection.yaml is the label people see); `flows/` tests; `inbox/` requests; `sources/` raw material; `payloads/` saved requests, numbered `#42`; `history/` what runs sent, which you never read.
- `apistack schema <workspace|collection|endpoint|flow|auth-profile|inbox-item|payload>` prints the JSON Schema of a file kind. Read it before writing one.
- `apistack search <words>`, `apistack get <collection>/<id>`, `apistack endpoints` read what exists.

## Big APIs: import, share schemas, keep files small

- Given an OpenAPI 3.x document, run `apistack import openapi <file|url> --collection <name> --folders by-tag` (add `--dry-run` first) instead of writing endpoints by hand. It saves the original in `sources/` and never touches endpoints marked `human_verified` or `do_not_modify`.
- A schema used by more than one endpoint, or a big one, goes once in `collections/<name>/schemas/<file>.json` and endpoints point at it: `schema: { $ref: schemas/<file>.json }`. Never paste the same big schema into several endpoint files. `apistack guide` has the full `$ref` rules and an example.
- Keep each endpoint file under 30 KB. After writing files run `apistack info` and fix every problem and warning. For a size warning run `apistack schemas dedupe --collection <name>` (a dry run), then `--apply`; it only moves schemas that are repeated. If it finds nothing, the big schema is used once: move it unchanged to `schemas/<name>.json` and point at it with `$ref`, or ask the human.
- When a run needs approval the person may get a dialog in their own client (`approved_in_chat` or `denied` comes back); otherwise it waits for the web UI. Never claim something is approved: only the status `request_run` returns counts.
- `request_run` input has `path_params`, `query`, `headers` and `body`: the request body goes under `body`, and any other key is refused. A long response is cut in the record you read (`truncated`, `size`); the human can copy the whole one from the UI. Renaming a collection is `apistack collection rename <old> <new>`, run by the human with the server stopped.
- Do not shorten a schema to make it fit unless the human agrees; if you do, say so in `notes` and set `provenance.confidence: low`.

## Feedback about apistack itself

When the person asks you to report a problem or an idea about the tool (or agrees after you suggest it), write one note per topic with `write_feedback`; without that tool, write `feedback/<YYYYMMDD-HHMMSS>-<short-name>.md`. `apistack guide` has the format. The person reads it and sends it, so put no credentials, real host names, personal or business data in it.

## Rules that never bend

- Never log in, never ask for or handle a username, password, token or key. The human logs in in the web UI.
- Never call the API yourself (curl, scripts). Ask for a run with the `request_run` tool; a human approves where needed. Without that tool, ask the human to run it in the UI.
- Never lower `requires_human` or remove a human mark; propose it in the inbox instead.
- Never read, copy or quote files under `history/`: they hold what was sent, passwords included. Never put a credential into a payload.
- Never invent endpoints, fields or responses. Write only what a source or a real response shows, and set `provenance`.
- Do not write real private hostnames or personal data into examples.

## Connect as an MCP server (optional)

If your AI tool can start a local MCP server, register `npx -y klambox apistack mcp` with the environment variable `APISTACK_WORKSPACE` set to this folder's absolute path. The human starts the UI with `apistack serve` (the MCP server talks to it). Tools: `get_guide`, `workspace_info`, `list_endpoints`, `search_endpoints`, `get_endpoint`, `get_learned_schema`, `list_flows`, `list_variables`, `list_payloads`, `get_payload`, `save_payload`, `recent_changes`, `auth_status`, `inbox_list`, `inbox_resolve`, `request_run`, `get_approval`, `get_run_result`, `release_notes`, `write_feedback`.
<!-- apistack:end -->
