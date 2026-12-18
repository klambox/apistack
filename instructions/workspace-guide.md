# Working in an apistack workspace

A workspace is a folder of plain files that documents an API and how to test it. You work in it together with a human. The human sees and edits the same files in a web UI; you read and write them directly and use the tool to validate, search and ask for runs.

## Every session

Follow these steps in order. With the MCP server connected use the tool in brackets; without it, the command.

1. Read this guide once (`apistack guide`, or `get_guide`).
2. Look at the workspace: `apistack info` (`workspace_info`). Validation problems are listed at the end.
3. Read the inbox: `apistack inbox` (`inbox_list`). A `tool.updated` item lists what changed in the tool and what you have to do (`apistack release-notes`, or `release_notes`).
4. See what was edited since last time: `apistack recent <since>` (`recent_changes`), so you do not work from what you remember.
5. Handle the inbox items, closing each with a short note, then do what the human asked. If no one has asked for anything, say what is waiting and ask what to do first.
6. Before you finish: `apistack info` must show no validation problems and no warnings you caused, and read the inbox again, since the human may have added items.

**Updating apistack.** The person decides when. They stop `apistack serve` and close the MCP server (their AI tool), run `npx klambox apistack update`, then start them again; a running copy keeps the old code and, on Windows, can make the install fail. Run it for them only if they ask. Every machine that shares a workspace needs the same version. apistack converts the workspace's own data by itself (the `tool.updated` item says what changed): never rewrite files by hand to match a new version.

`apistack` means `npx klambox apistack` unless it is installed on the PATH. Run it inside the workspace folder, or pass `--workspace <dir>`.

## Layout

    apistack.yaml                       workspace name, environments (dev, staging, production ...)
    collections/<name>/collection.yaml  one API (or one version of it): base path, login profiles
    collections/<name>/endpoints/<id>.yaml   one endpoint per file (may sit in subfolders, see Folders)
    flows/<id>.yaml                     ordered steps that call endpoints (tests, data set-up)
    payloads/<collection>/<endpoint-id>/<id>.yaml   saved requests, one per file (see Saved payloads)
    history/                            what runs sent, as sent; kept out of git, leave it alone
    inbox/<id>.yaml                     requests between the human and you
    .apistack-seq                       the number counter of this machine; written by apistack, leave it
    .apistack-version.json              last tool version that opened the workspace; written by the server, leave it
    feedback/<name>.md                  notes about apistack itself, for the human to send to its maintainers
    sources/                            raw material you were given (OpenAPI files, notes)

The files are checked against JSON Schemas. Print one with `apistack schema <workspace|collection|endpoint|flow|auth-profile|inbox-item|payload>` and read it before writing a file of that kind. Never guess a field name.

## Feedback about apistack

This is for problems and ideas about the tool, not about the API you document (those go in the inbox).

- Write only when the human asks, or after they agree to your suggestion. One topic per file.
- Use the `write_feedback` MCP tool (title, kind: bug, idea or question, Markdown body). It records the tool version, operating system and time itself.
- Without MCP, write `feedback/<YYYYMMDD-HHMMSS>-<short-name>.md` starting with a front matter block: `---`, `title:`, `kind:`, `created_at:` (ISO 8601), `---`.
- Body sections: `## What I did`, `## Expected`, `## What happened`, `## How to reproduce`.
- The human copies these and sends them outside. Never include credentials, real host names, personal or business data or real response bodies; use placeholders such as `<env:dev>` and made-up values. The tool masks what it recognises, but it cannot recognise everything.

The human reads, writes, edits, copies and deletes them in Help, Feedback. Do not change a note the human wrote unless asked.

## Environments and URLs

Environments live in `apistack.yaml` (`id`, `name`, `url`, `production: true` for production). A collection adds its `base_path`. Never write real hostnames of private systems into examples; use placeholders unless the human gave the real URL.

## An endpoint file

    schema_version: 1
    id: pets.create                    # stable, unique in the collection, never renamed casually
    method: POST
    path: /v1/pets
    summary: Create a pet              # one line
    tags: [pets]
    status: draft                      # draft | verified | deprecated; only the human sets verified
    requires_human: true               # true: every agent run waits for approval; you may not lower it
    safety: write                      # read | write | destructive; when unsure choose the more dangerous
    auth: { profile: shop-user }
    request:
      body: { content_type: application/json, schema: { type: object, required: [name], properties: { name: { type: string } } } }
    responses:
      "201": { description: Created, schema: { type: object, properties: { id: { type: integer } } } }
      "400": { description: Invalid body }
    provenance: { source: sources/petstore.openapi.json, confidence: medium }   # where each fact came from

### Collection name and title

A collection has a fixed `name` (its folder, lowercase letters, digits, `-` and `_`) and an optional free-text `title` that people see in the UI. The `name` is the key for logins, flows (`collection/endpoint`), runs and approvals, so use it in every tool call and never rename the folder by hand: renaming it is `apistack collection rename <old> <new>` (the human runs it with the server stopped), which moves the folder, saved logins, runs, approvals, flows and the rest together. `apistack collection create <name> --base-path /api/v4 --environment <env> [--login-from-import]` makes a new collection.yaml. The `title` can be any text and can change anytime without affecting anything else.

### Shared login

`share_login: true` in `collection.yaml` (a checkbox in the collection dialogs) lets collections use one login. It applies when both collections set it and their login requests have the same method and full address (environment URL, prefix and path) in that environment. Only each collection's default profile takes part. Logging in or out of one then covers all of them. A token is shared only if it was obtained at that same address, so one saved before this feature needs a new login. It is the human's choice: do not turn it on unasked.

### Folders

Endpoint files may sit in subfolders of a collection's `endpoints/` folder, up to 4 levels deep, for example `endpoints/auth/v2/auth.login.yaml`. A folder only groups endpoints in the list: it is not part of the id or the URL, and moving a file between folders changes nothing else. Ids stay unique across the whole collection, not per folder. Folder names are lowercase letters, digits, `-` and `_`. Folders that start with a dot and symbolic links are ignored. `apistack endpoints` shows each endpoint's folder.

### Path prefix per endpoint

A collection's `base_path` (for example `/v3`) is put between the environment URL and every endpoint path. An endpoint can override it with its own `base_path`: `""` for no prefix (a login at `/api/login` while the rest is under `/v3`), or another prefix such as `/v2`. Leave it out to inherit the collection's.

### Form bodies (multipart or urlencoded)

When an API takes a form instead of JSON, set `content_type` to `multipart/form-data` or `application/x-www-form-urlencoded` and describe the fields as a flat object schema. Each field is a string, number or boolean; the tool encodes the body itself (do not write a boundary). Mark secret fields `format: password` so their values are hidden in the UI and masked in run records and approvals; an agent may not send a value for them. The history of what was sent keeps them as typed (see Saved payloads).

    request:
      body:
        content_type: multipart/form-data
        schema:
          type: object
          required: [Username, Password]
          properties:
            Username: { type: string }
            Password: { type: string, format: password }

Not supported yet: file fields (`format: binary`), several files, nested objects and arrays inside a form.

Write only facts that come from a source or from a real response. If you are unsure, set `confidence: low` and say so in the description.

## Documenting an API from a source

1. Put the raw source in `sources/` (or note where it is).
2. If the source is an OpenAPI 3.x document (a file or a URL), do not write the endpoints by hand. Look first, then do it:

        apistack import openapi sources/shop.openapi.json --collection shop --folders by-tag --dry-run
        apistack import openapi sources/shop.openapi.json --collection shop --folders by-tag

   It makes one draft per operation (`status: draft`, `requires_human: true`), puts every component schema in `collections/shop/schemas/` once and points at it with `$ref`, and keeps a copy of the document in `sources/`. `safety` is only a guess from the method and the words in the path (`provenance.confidence: low`), so check it. It never replaces an endpoint that is marked `human_verified` or `do_not_modify` or has `status: verified`, and skips existing ids unless you pass `--overwrite`. It does not call any API. Swagger 2.0 is not read: ask the human to convert it to OpenAPI 3.
3. For any other source, create one endpoint file per operation. Fill `summary` (one line), `description` (what it does, when to use it, its side effects), parameters, the request body schema, every response the source states, `safety` and `tags` that group it with related endpoints of the collection. A draft the import made gets the same pass where its `summary`, `description` or `tags` are thin. A schema that two endpoints share, or a big one, goes in `schemas/` and is referenced (next section); never paste it into several endpoint files.
4. Set `provenance` on each endpoint. Run `apistack info` and fix every problem and every warning it lists.
5. Tell the human what you added and what you were unsure about.

The import names endpoints from the path (`/api/v4/well/create` under a collection with `base_path: /api/v4` is `well.create`), guesses `safety` from the verb (get, list, open, search, export, compare and the like read; create, update, force, lock and the like write; delete and remove destructive; anything unclear write), and turns a login-looking operation (a POST to login, token or authenticate) into `auth.login` with `role: login`, `auth: { none: true }` and its own empty `base_path` when it sits outside the collection's prefix. All of it is a guess (`confidence: low`) for the human to check. Do not put a real password in `examples`: `apistack info` warns about one, and a login endpoint cannot save one.

## Shared schemas with $ref

A schema used by more than one endpoint lives once, in `collections/<name>/schemas/<file>.json`, and an endpoint points at it. Example, in the collection `shop`:

    collections/shop/schemas/geo.json
        { "type": "object", "properties": { "lat": { "type": "number" }, "lon": { "type": "number" } } }

    collections/shop/schemas/address.json          (a schema file can point at another one)
        { "type": "object", "required": ["street"], "properties": { "street": { "type": "string" }, "geo": { "$ref": "schemas/geo.json" } } }

    collections/shop/endpoints/addresses.create.yaml
        request:
          body:
            content_type: application/json
            schema: { $ref: schemas/address.json }
        responses:
          "201": { description: Created, schema: { $ref: schemas/address.json, description: The saved address } }

Rules:

- The only form is `schemas/<file>.json`, optionally followed by `#/json/pointer` (for example `schemas/all.json#/$defs/address`), relative to the collection. Use the same form inside schema files; a bare `#/...` there means the same file. `..`, absolute paths, URLs and links that leave `schemas/` are refused.
- It works where a schema goes: `request.path_params.*`, `request.query.*`, `request.body.schema`, `responses.*.schema`, and anywhere inside those schemas.
- Keys next to `$ref` (such as `description`) are laid over the referenced schema.
- A schema cannot contain itself, directly or through others. That is reported as a problem and the loop is left open.
- A missing file, bad JSON or a refused path is a problem that names the endpoint and the `$ref`; `apistack info` lists it.
- Everything that reads an endpoint (the card, validation of runs, search, the UI) sees the full schema. Edit the shared file once and every endpoint using it follows. The approval hash covers what is sent, not schemas, so editing a schema never voids an approval.

## Keeping files small

Every request reads the endpoint files, so size matters. Keep one endpoint file under 30 KB (the default of the warning; the human can change it with `limits:` in `apistack.yaml`). If `apistack info` shows a WARNINGS section:

1. `apistack schemas dedupe --collection <name>` prints what it would move into `schemas/` and the size before and after. It writes nothing.
2. Run it again with `--apply` when the plan looks right. It proves every endpoint is the same afterwards and puts everything back if not. It leaves endpoints marked `human_verified` or `do_not_modify`, or with `status: verified`, alone and lists them.
3. If it reports nothing repeated, the big schema is used by one endpoint only. Move it unchanged to `collections/<name>/schemas/<name>.json` and put a `$ref` in the endpoint (no shortening), or ask the human.
4. Run `apistack info` again.

Never shorten or drop parts of a schema to make a file fit unless the human agrees. If you do, say so in the endpoint's `notes` and set `provenance.confidence: low`.

New material is a draft (`status: draft`). Anything marked `human_verified`, `do_not_modify` or `status: verified` is changed only by proposal: ask in the inbox instead of editing.

## Running requests

You cannot call the API yourself. Use `request_run` (MCP) and the server decides: it may return `pending_approval` (a human must approve in the UI), `needs_login` (the human logs in on the Auth page) or `refused`. Tell the human when something waits for them. Then follow up with `get_approval` and `get_run_result`; results are redacted and checked against the contract. Without MCP, ask the human to run the endpoint in the UI and read the result from the workspace.

When a run needs approval, `request_run` may ask the person right in their own client: a dialog shows the request (method, URL, safety, why, the body's field names, a short reference) and they approve or deny there. You then get `approved_in_chat` (with the redacted run), `denied`, or, if their client cannot ask, they cancel, or nobody answers, `pending_approval` with a `note`: it then waits for the web UI and you follow up with `get_approval`. The answer comes from the person's client to the server and never passes through you; the approval is bound to that exact request, and is recorded as approved in the chat or in the UI. Do not tell the person something is approved, and do not ask them in plain text to approve: only the returned status counts. `approvals: { chat: false }` in `apistack.yaml` turns the dialog off.

`input` of `request_run` has exactly four keys: `path_params`, `query`, `headers` and `body`. The body of the request goes under `body`; fields written at the top level are not a body. Any other key is refused with its name (it used to be dropped, and the request went out with no body and came back 415). The same shape is the Payload box in the UI: a document with those keys, not the body itself. If the human pastes a body there, the UI asks before sending it as the body.

A response longer than `limits.response_chars` of `apistack.yaml` (default 20000) is cut in the run record you read, with `truncated: true`, `size` (the real length) and `shown`. The contract check and schema learning used all of it. The human can copy or save the whole masked response from the UI; you cannot, and should not need to.

Real runs teach the tool what an endpoint returns: the learned schema (`get_learned_schema`). It is not the contract. Suggest promoting fields to the human; do not copy them into the contract yourself.

## What changed lately

Saving or deleting a payload puts nothing in the inbox. `recent_changes` (or `apistack recent`) lists what was added, changed, moved or deleted, when, and by whom: the person, an agent, or something outside the tool (an editor, a git pull). It gives names and ids only. Pass the `now` it gave you last time as `since` (the CLI prints it with `--json`); without one it covers 7 days. A fresh clone or checkout makes every file look just changed.

## Flows

A flow is a list of steps, each calling an endpoint (`collection/endpoint-id`) with inputs, `extract` values for later steps, `assert` checks, and `cleanup: true` for steps that undo earlier ones. Never put a login endpoint in a flow. Flows are not run by the tool yet; write them so they can be.

## The inbox

Items in `inbox/` are requests between the human and you. Read each, do the work, then close it (`inbox_resolve`, or set `status` as the schema allows) with a short note. If you cannot finish, set `needs_human` and say what you need.

## Other tools

`list_endpoints` and `list_flows` list what the workspace holds without searching; `auth_status` says which login profiles are logged in (status only, never a credential).

## Saved payloads

A saved payload is one request for one endpoint, kept so it can be used again. Use `list_payloads`, `get_payload` and `save_payload`, or read and write the files. The request has only `path_params`, `query`, `headers` and `body`.

- What the person saves is kept exactly as written, so a file may hold a password they typed. Never copy such a value into another file, a report or the chat. `get_payload` shows secret fields as `[redacted]`.
- Never write a credential into a payload. Credential headers are refused: they come from the auth profile.
- A login endpoint has no payloads.
- Every saved payload has a `number`, unique in the workspace and shown as `#42`; a person refers to it that way (`get_payload` takes `number`). apistack gives it: never write or change it. A file you write without one gets one. `name` is optional. History entries have numbers from the same series, but you are never shown history: if `get_payload` finds no saved payload with a number the person gave you, ask them to save it as a payload (it keeps the number).
- apistack moves the `examples` of an endpoint file into payloads by itself (each gets a number) and takes them out of the file, when payloads are next read. Do not put them back; read the file again before you edit it. Examples that are not a request, or hold a real-looking password, stay in the file.
- One saved payload can be the endpoint's example (`example: true`). The person sets it; leave that line as you find it. `get_endpoint` shows it in `examples`, in place of the list in the endpoint file.
- `history/` holds what each run sent, before anything is masked, so it can hold passwords the person typed (and, masked, the latest response of each). Do not read it, copy from it or quote it: use `get_run_result` (masked) for what a run did. No MCP tool returns it. How long it is kept is `history.keep_days` in `apistack.yaml` (default 90, 0 keeps it). Everything deleted leaves `.trash` after 30 days.

## Variables

The human keeps named values (an order id, a customer id, generated GUIDs) in the UI. `list_variables` shows them. They are for filling payloads; do not store secrets in them or repeat them elsewhere.

## Hard rules

See the rules in `agent.md` (printed after this guide by `apistack guide`): no logging in, no credentials, no lowering `requires_human`, no direct calls to the API, nothing against production without approval.
