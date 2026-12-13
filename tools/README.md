# Tools exposed to AI agents

These are thin clients of the apistack server (MCP and CLI). They never run requests themselves and
never accept credentials. The runner, the approval gate and the secret store live only in the server.

| Tool | Purpose |
|---|---|
| `workspace_info` | summary, inbox count, validation problems |
| `list_endpoints`, `search_endpoints`, `get_endpoint` | browse and read contracts |
| `get_learned_schema` | what real runs taught the tool about an endpoint (read only; only the human promotes it) |
| `list_flows` | list flows |
| `list_variables` | the person's variables (global and per environment); a dynamic one (GUID, random, timestamp) shows a fresh sample on each read |
| `list_payloads`, `get_payload`, `save_payload` | saved requests, numbered `#42`; secret fields are blanked and no credential can be saved |
| `recent_changes` | what changed lately and who changed it: names and ids only |
| `get_guide`, `release_notes` | the working guide and rules; what changed in the tool |
| `write_feedback` | a note about apistack itself, for the person to send |
| `auth_status` | which profiles are logged in (status only) |
| `inbox_list`, `inbox_resolve` | the human-AI working inbox |
| `request_run` | ask the server to run an endpoint; may return `pending_approval`, `approved_in_chat`, `denied`, `needs_login` or `refused` |
| `get_approval`, `get_run_result` | follow up on a request; results are redacted and checked against the contract |

There is deliberately no tool to log in, approve, or set a credential. Those exist only on the UI surface of the server.

Planned: `save_draft`, `propose_change`, `get_flow`, and a versioned JSON Schema for every tool input and output in `schemas/tools/`.

## Use with an MCP client

Start the UI for the workspace (`apistack serve <workspace>`), then register the MCP process (stdio). Example client config:

    {
      "mcpServers": {
        "apistack": {
          "command": "node",
          "args": ["/path/to/apistack/bin/apistack.mjs", "mcp"],
          "env": { "APISTACK_WORKSPACE": "/path/to/your/workspace" }
        }
      }
    }

The MCP process finds the running server through `<workspace>/.apistack-server.json`, or `APISTACK_URL`.
