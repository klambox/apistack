# Changelog

## 1.0.7

- apistack is now under the MIT license. Versions up to 1.0.6 remain under Apache-2.0. The NOTICE file is removed; the notices of the bundled web editor (CodeMirror, MIT) stay in web/vendor/THIRD_PARTY_LICENSES.txt.

## 1.0.6

- `npm run check-licenses`, run in CI: everything that ships (the production dependencies of every platform in package-lock.json, and the code bundled in web/vendor) must be MIT, ISC, BSD or Apache-2.0. Inside only: nothing changes for users.

## 1.0.5

- An older apistack opening a workspace that a newer one has opened no longer numbers payloads or moves `examples` out of endpoint files: it shows what is there and says to update.
- The cache of parsed payload files is capped lower (32 MB of text).
- Tests: a request that meets a socket the server already closed is sent once more (seen on slow Windows runners).

## 1.0.4

- Fixed: the Payloads tab was very slow in a large workspace (many endpoints, or many or large payloads). Payload files are now parsed again only when they change, the tree's index no longer opens history request files, and its counts load the workspace once instead of three times per endpoint. Measured with generated data: 500 endpoints went from 6 s to 0.06 s, 100 payloads of 100 KB from 3.4 s to 6 ms, the index of 300 history entries of 200 KB from 0.25 s to 3 ms. The first open after the server starts still reads every file once.

## 1.0.3

- Updating: stop `apistack serve` and the MCP server, run `npx klambox apistack update`, start them again. The update notice, the guide and an older tool opening a newer workspace now say so.

## 1.0.2

- Inside only: the server's service methods are named after who may call them, a test keeps AI routes away from the person's methods, and and an unused prompt file is gone: the guide now says what a good `description` and `tags` hold. Nothing changes in the page.

## 1.0.1

- Fixed: `apistack recent` opened the web UI for a folder called `recent` instead of listing what changed.
- The guide, the rules and the AGENTS.md block now give one order for a session, list every MCP tool, and say never to read `history/`. apistack refreshes the block in your AGENTS.md when the server starts.

## 1.0.0

The base is complete: apistack can be used for basic API testing, by a person and an AI together.

- Fixed: the arrow of the payload preview stays level with the chip under the pointer.
- API Docs names the kept request the editor holds, under it: `example #42` or `user defined #23` (history is not compared: with large requests it would slow the page). A click opens it in Payloads. Save as is off for what is already saved, and off altogether when it is the example.
- The editor tools are in four sections: format, payload, undo and redo, search.
- API Docs: Save as, in the tools of the request editor, keeps the request as a payload without sending it, as a user defined payload or as the example. A request that is already saved is not saved twice.
- API Docs no longer has an Examples box when editing an endpoint (except a login endpoint): examples are payloads now.
- History entries have numbers too, from the same series. Saving a history entry as a payload keeps its number. An AI is still never shown history. History numbers are local to one machine: if a payload that arrives from elsewhere has the same number, the history entry gets a new one.
- One request is one chip: a saved payload carries all the runs of its content, and no history chip is shown beside it.
- Payloads: the head above a request is the same for every kind (number, kind, name, then status and time), with the same buttons in the same places. A click on the number copies it. `#42` in the search box goes to that payload only.
- The list shows numbers only to start with; a `#` button above it switches to names and times. Numbers only sit in equal columns.
- A note follows the pointer over a payload chip: number, kind, name, status, when, where and who.
- Every saved payload has a number, shown as `#42`, unique in the workspace. apistack numbers existing payloads by itself on first use. An older apistack reports a numbered payload as invalid: update every machine that uses the workspace.
- A payload no longer needs a name: New, Clone and Set as example save straight away.
- Two machines can still give out one number before their changes are merged. Payloads then offers Renumber on the newer one.
- An older apistack reports a payload marked as the example as invalid. Update every machine that uses the workspace.
- In Payloads, the row under the search shows only the kinds you pick: Example, User defined, History.
- Any saved payload or history entry can be set as the endpoint's example. The docs and your AI show it, and you edit it like any payload.
- Examples written in endpoint files are moved into payloads by themselves, so each has a number; apistack rewrites those files (only the `examples` block is cut out) and tells the agent. Login endpoints keep theirs. So do examples that are not a request, and ones holding a real-looking password: Move to payloads is there for the latter.
- Payloads shows what the latest run of a request answered, under the request. It is kept beside the history entry, masked like other run records, and deleted with it.
- A value in a payload can be watched, as well as one in a response. Headers and keys that read like secrets cannot.
- A "Recent changes" button at the top lists what was added, edited, moved or deleted in the last 30 days, and whether it was you, your AI or something outside the tool, on a timeline by day and time. Click a line to open the endpoint or payload.

## 0.16.0

- An older apistack reports an `apistack.yaml` with `history` (written when you change how long history is kept) as invalid. Update every machine that uses the workspace.
- Payloads: a new tab to keep requests per endpoint. Save, edit, copy and delete them; files live under `payloads/` in your workspace. Deleting an endpoint or folder moves its payloads to `.trash`; renaming a collection keeps them. Login endpoints have none.
- AI clients can list, read and save payloads (`list_payloads`, `get_payload`, `save_payload`). They cannot save credentials and see secret fields blanked.
- A payload you save is stored exactly as written, secrets included, and your agent can read the file.
- Chips are smaller across the tool.
- Payload counts follow the search and the days chosen.
- The payload editor in Payloads has the tools of the one in API Docs: example, last run, empty, the schema check, suggestions from watches and variables, and Use in the Watch panel.
- Payload chips: 300 at a time with "Load more", arrow keys move the selection, and hovering a chip shows exactly what a click opens.
- Saving or deleting a payload puts no notice in your AI's inbox. The AI asks for what changed instead: `recent_changes` (MCP) or `apistack recent`, with names and who did it, never a request or a value.
- In Payloads, the endpoint list folds after you pick a chip only once the pointer leaves the panel.
- Payload chips can be grouped by date, type or status, and shown compact or one a row.
- Payloads has a calendar of the days things were sent: a strip of weeks, or a year of days; pick a day or a range to narrow the list. Clicking a collection or folder name there shows everything under it. With a watch pinned, its line is highlighted in the payload and in the preview.
- Run history: every run keeps what it sent under `history/`, **as sent**, passwords typed into the request included (a login and its token are never in it). The folder is added to `.gitignore`; entries unused for 90 days are deleted (Settings, Workspace), and each can be deleted by hand. Everything deleted (endpoints, payloads, history, feedback) is removed from `.trash` after 30 days. **This applies to what is there already:** older deleted files go the first time the new version starts. Payloads shows them as clock chips, and **Last run** now loads exactly what was sent, unmasked. AI clients get no history through MCP, but can read the files.
- One button style across the tool: actions are quiet (no fill, no border) and each view has at most one filled button. Edit, Cancel and the feedback actions are icons. Removing turns red when you point at it or focus it, and is filled red only in the dialog that asks; the safe answer there is still the focused one.

## 0.15.0

- Collections can share a login: "Share login with matching collections" in the New collection and Details dialogs, off by default. It applies when both opt in and their login requests have the same method and address. Logging in or out of one covers all of them. Log in once again after updating, so the saved token can be shared. An older apistack reports a `collection.yaml` that uses it as invalid.
- Enter in a field of a dialog takes its default button. The login dialog starts in the first field.
- Enter also works in Settings for opening a workspace and creating the vault.

## 0.14.1

- You can write your own feedback notes and edit any note in Help, Feedback.
- In the inbox and approvals lists, open items are no longer squeezed behind a long history.
- The environment name and URL on the Payload row no longer sit higher than the title when the "Log in" button is there.
- The Details button left the collection bar; it is in the collection's "..." menu in the left panel.
- Neon is the default theme. A theme you picked is kept; if you never picked one you will see Neon.

## 0.14.0

- Feedback about the tool: your AI writes it as Markdown in the workspace's `feedback/` folder (`write_feedback` MCP tool), when you ask.
- Help has a Feedback tab: read each note, copy one or all with the tool, operating system and Node versions, delete (to `.trash/`). Stored logins and environment addresses are masked; read it before you send it.

## 0.13.0

- When the server opens a workspace with a newer version, one "tool updated" item is left in the inbox with the notes and what the AI has to do. The managed block of AGENTS.md is refreshed.
- `apistack release-notes` and the `release_notes` MCP tool; `apistack info` says when the workspace was last used by an older version.
- The server records the last version in `.apistack-version.json` in the workspace.
- A Help window with About and Guide.

## 0.12.0

- A new wordmark: tube letters in the neon skin, with "api" lit in your accent colour and glowing with the Glow setting; weights of the system font in the other skins.
- Licensed under Apache-2.0.
- The repository moved to klambox/apistack and starts there without the earlier git history. If you installed it from the old address, remove that copy and install it again; your workspaces and per-user files are not touched.

## 0.11.8

- Windows: opening the same workspace with different letter casing no longer makes its watches and variables seem to disappear. Data written under one earlier spelling is moved over; nothing is overwritten. If two spellings had each collected their own, only one set comes over and the other file stays untouched in the per-user folder. If you opened it with a casing other than the one on disk, the address of the page changes once, so what the browser remembers (held results, open folders, unsent payloads) starts again.
- Saving the environments is refused when the file changed after the list was loaded, so an edit made meanwhile (by the agent, say) is not erased. Your edits stay on screen until you choose to load the latest.
- Internal: the service is split into one file per area, with no change in behaviour.

## 0.11.7

A consistency pass.

- Every file the tool keeps is now replaced in one step, so a crash or a reader at the wrong moment never sees half a file. A read-only file is still not overwritten.
- One damaged approval record no longer hides all the others.
- Every confirmation that removes something now has the safe answer filled and focused, and the action with a red border.
- Searching ignores the stroke on the letter d, as ids already did.
- Unsent payload drafts moved to a new browser key (carried over automatically).
- Tests use a throwaway per-user folder and never touch the real one.
- The confirmation before a destructive or production request now focuses Cancel.
- Run, approval and settings records now carry a version field, as the other records already did.
- Fixed a test that timed out on slow machines and made the automatic checks fail.

## 0.11.6

- Fixed: the URL in the Payload header sat higher than the text beside it.
- Fixed: a tooltip stayed on screen when the page was redrawn under it, for example after switching environment.

## 0.11.5

- The auto format switch shows its icon struck through when it is off.

## 0.11.4

- A run's response no longer has its own Format button in the text area; the auto format switch above it does that.
- A new icon for formatting (braces with a spark), used by the Format tool and the auto format switch.

## 0.11.3

- Header tabs: a section that is not ready yet is no longer shown greyed out; the selected tab's underline sits on the header's line; arrow keys, Home and End move between tabs; more tabs than fit scroll sideways.
- Text in chips is centred vertically, whatever the platform's font.

## 0.11.2

- The workspace name moved from the header to the left panel, above the collections. "New collection" is now a + button on that row, in line with the buttons on the rows below.
- The left panel's two rows line up with the collection bar and the endpoint header beside them.
- Fixed: a workspace with no collections stayed on "Loading collections" instead of saying how to create one.
- A server problem shows in red in that row and is not cut off.

## 0.11.1

- The header shows the tool's version next to the name.
- The header lines up with the page below it: the workspace name ends where the left panel's search box does, and the tabs start with the middle section. This follows the left panel when you resize it.
- The inbox and approvals lists are laid out alike: what is still open with one action for all of it (Dismiss all, Deny all, which the agent sees), and what is finished with Clear, which only hides those rows in this browser.
- Confirmations for emptying a list now highlight and focus "Keep them"; the action has a red border.
- The first line in the Watch panel is level with the line under the endpoint header.

## 0.11.0

- The left panel can be resized: drag its right edge, or focus it and use the arrow keys (Shift for bigger steps). Double-click or Home restores the default width. The width is saved with your appearance. Not on narrow screens, where the panel is a drawer.
- A floating Watch panel now collapses when you click elsewhere on the page. Dock it to keep it open. Menus, dialogs and notifications do not count as elsewhere.
- The default text size is now 120% (was 130%), and the range is 90% to 150%.
- The line under the left panel's head is level with the line under the endpoint header.

## 0.10.1

- The default text size is now 130% of the sizes the stylesheet was written at, and the Font size slider runs from 100% to 160% with the default in the middle, so people can go smaller or bigger. Nothing is saved while it is at 130. A size you saved before keeps working (one under 100 is brought up to 100); anyone who had left it at the old 100% now sees 130%, which is the point of the change.

## 0.10.0

**Approve in the chat.** When an agent's run needs approval and the person works with the agent in an MCP client that can ask questions (elicitation), `request_run` now asks them in a dialog of their own client, so the web UI is not needed.
- The dialog is built by the MCP server from what the apistack server recorded about the request, never from the agent's words: warnings first (PRODUCTION, DESTRUCTIVE, WRITES DATA), then the request (method and redacted URL), the endpoint and environment, safety, why approval is needed, the body's field names (not values), and a short reference of the request hash. Values the agent chose (URL parts, field names) are cleaned of control and bidirectional characters, capped and labelled. You chose a summary, not the whole body.
- The answer goes from the person to their client to the MCP server, not through the model. Only an explicit accept of "approve" approves; a decline or "deny" denies; cancel, a timeout, an unclear answer or an error leave the approval pending for the UI. The agent gets `approved_in_chat` with the redacted run (never the exact response text), `denied`, or `pending_approval` with a `note`.
- The MCP server relays the answer to a separate route, `POST /api/mcp/approvals/decide`, bound to the approval's id and request hash (a changed endpoint or request is refused as before). The route needs a key made when the server starts, kept in memory there and in a 0600 file in your per-user config folder (not in the workspace), removed when the server exits. It is not an agent route and the web UI token does not open it. No new MCP tool was added, and none can approve.
- An approval answered in the chat and in the UI at the same moment is sent once: the first claims it, the second is told it is already being decided.
- One dialog at a time, at most 5 a minute; beyond that the request waits for the UI. `approvals: { chat: false }` in `apistack.yaml` turns it off; a client that cannot ask, or a server without the key file, falls back to the UI exactly as before.
- Every approval now records `decided_via` (`ui` or `mcp_elicitation`) and `decided_client` (the client's own name and version, for example `my-client 1.0.0`); `audit.log` has the same on `approval_granted` and `approval_denied`. Older records count as the UI.
- The shield button stays while there are decisions from the last 7 days, and its list has a "Recent decisions" section: endpoint, how it ended, "in the chat" or "in the UI", and when. The badge still counts only what waits for you.
- What this does and does not protect: like the web UI token (which the page's HTML carries), the key can be read by a program that runs as you and can read your files, so a shell-capable agent is not stopped by either; the gate is for an agent that works through the MCP tools and the agent API. One thing to set up on your side: some clients let a hook in a settings file answer these dialogs without you (that is how it was tested here), and may reload that file while a session runs. An agent that can write the client's settings could add such a hook and approve its own requests. Deny the agent writes to those settings, or turn the chat dialog off with `approvals: { chat: false }`.
- Checked with a real MCP client (a hook answered the dialog, the request ran and was recorded as approved in the chat under that client's name), and with an SDK client in tests (approve, decline, cancel, a client without elicitation, the key and hash checks). Not checked: other clients' dialogs, and an interactive session with a person at the dialog.

## 0.9.2

- Settings, Appearance has a Font size section after Theme: a slider from 80% to 140% of the default (step 5) with a Reset button. It scales the text of the whole interface (every font size in the stylesheet is multiplied by `--fs`), the editors included; buttons, rows and columns keep their size. It is saved in the per-user appearance file (`fontSize` in ui.json, 100 means unset), so every workspace uses it, and it is applied before first paint.
- Number on each row is its own section after Font size, no longer wedged between Theme and its colour settings.

## 0.9.1

- Response header: an Auto format toggle (the format icon) sits before the Form and Raw icons. When on, a response is pretty-printed as it arrives (a cut-off one as far as it goes; text that is not JSON is left alone), so it can be folded straight away. It is off by default, because a response is otherwise shown exactly as the server sent it, and it is remembered in this browser.
- Inbox: a Dismiss all (N) button in the header closes every open item (new, seen and needs_human) as dismissed, after a confirmation that says how many, and records each one as a human's dismissal plus one `inbox_dismissed_all` line in `audit.log`. It is a UI-only route; the agent cannot call it.

## 0.9.0

**A payload typed without `body` no longer goes out empty.** The Payload box is a document `{ path_params, query, body }`, not the body. Fields written at its root used to be dropped and the request was sent with no body (the server answered 415). Now, before anything is sent:
- If every root key is a field of the endpoint's body (its schema, `$ref`s followed, `allOf`/`oneOf`/`anyOf` included) and there is no `body` key, Run asks once: "Send this as the body?" and, on Yes, wraps the keys in `body` and rewrites the Payload text to show what was sent. Nothing is changed without that yes (design choice: confirm, not silent repair).
- A key that fits nowhere, or fields mixed with `path_params`/`query`, is not sent. The status line names the keys and Run is greyed out with the same text as its tooltip.
- An endpoint that documents a body, with a payload that has none (a POST, PUT or PATCH), asks "Send without a body?" before sending.
- A form (multipart or urlencoded) does the same with the form's field names: "Send these as the form?" fills the form and sends.
- A 415, or a 400/422 that talks about a body, on a request that had none adds to the run's `drift`: the request had no body, the Payload needs a `body` key.
- The agent side agrees: `request_run` input is strict (MCP) and the server refuses an unknown key with its name (and a hint when the key looks like a body field). Nothing is sent. The approval hash is computed on the request that is really sent, so a wrapped body hashes as a body written under `body`.

**Long responses.**
- `limits.response_chars` in `apistack.yaml` (default 20000, minimum 1000) sets how much of a response a run record keeps and an agent sees; the login answer uses it too (it was a second, fixed 20000).
- The contract drift check and schema learning see the whole response (learning used to get a cut-off string and learn nothing from a big JSON). A cut record says `size` (real length) and `shown`.
- The person who ran it can copy or save the whole response from the response box (Copy all, Save all). It is masked exactly like the rest (tokens, passwords, secret fields), kept in the server's memory only (the last 5 cut responses of this session), never written to `runs/`, only reachable through the token-guarded UI route, and each read is added to `audit.log` as `full_response_read`. `get_run_result` still gives an agent the cut copy with `truncated: true`, `size` and `shown`.

**Smaller things.**
- A `.apistack-server.json` whose process is gone (taskkill /F, a crash) is no longer trusted: the MCP server checks the pid and the health route, and a starting server replaces it and prints one line saying so.
- `apistack <command> --help` prints that command's usage (it was read as a folder name). `apistack endpoints --collection <name>` filters (an unknown collection is an error); `search` takes it too.
- `apistack collection rename <old> <new>` moves the folder (observed data with it), `name` in collection.yaml, saved logins (copied under the new key first, the old ones removed last; token vault must be unlocked), run records, approvals (waiting ones are marked stale, because the approval hash covers the collection name), flow steps, other collections' `auth_from`, inbox targets and watches, and records it in `audit.log`. It refuses while a server for the workspace is running, and prints what it could not reach: this browser's pins, folds and held run results stay under the old name. No UI button yet.
- `apistack collection create <name> [--title] [--base-path /api/v4] [--environment id] [--login-from-import]` writes collection.yaml (the last flag adds an auth profile that points at `auth.login`).
- A password-looking value in `examples` or `request.body.example` (a field called password/secret/pwd/pin, or marked `format: password` or `writeOnly`) is a warning in `apistack info` and Settings unless it is a placeholder (`<password>`, `{{pw}}`, `***`, empty...). A login endpoint cannot save one at all.
- `import openapi`: ids come from the operationId, else from the path (`/api/v4/well/create` is `well.create`; path parameters are dropped; with no collection base_path a leading `/api` and `/v4` are left out of the id only). Safety is guessed from the verb of the last path segment: get, list, open, search, export, compare, templates, count, find and the like read; create, update, add, copy, set, setup, force, lock and the like write; delete, remove and the like destructive; unclear is write. Always `confidence: low`, `requires_human: true`. The first POST to login, token or authenticate becomes `auth.login` with `role: login`, `auth: { none: true }` and `base_path: ""` when it is outside the collection's prefix; a new collection gets an auth profile for it.

Not done: a Rename button in the UI; moving this browser's pins and folds on rename; Swagger 2 and remote `$ref`s in import (as before). Not run against a real OS keychain or vault, only the in-memory store.

## 0.8.1

- The left list lines up. Every row (collection, folder, endpoint, pinned endpoint) ends the same way: an indicator (the number, the login key, or the collection's login dot, all centred on one line) and then an action button (the pin on an endpoint, `...` on a folder and on a collection). Before, a folder's hidden tools pushed its count left of the endpoints' counts, the collection dot sat on its own, and the pin covered the count on hover. A count never hides on hover now. An indicator takes room only when there is something to show, so a name keeps the space it had; names were measured against 0.7.2 on the same pane width and are not cut anywhere they were not before. Checked by measuring the column centres of every row in the wide layout and the 375px drawer, and with `hover: none`.
- The collection row's New folder, Move up and Move down moved into its `...` menu (with New endpoint), and the `+` on a collection or folder now floats over the end of the name on hover instead of reserving room. On a touch screen the `+` is not shown; the `...` menu has the same action.
- New setting, Settings, Appearance, Number on each row (kept in this browser): **Run history** (default) shows the run results this browser holds, an endpoint's own and a folder's total below it; **Items inside** shows how many endpoints a folder holds, subfolders included, and endpoints show no number. The tooltip says which one it is. Zero shows nothing.
- Every read-only JSON now looks and folds like the Payload editor: the same colours, fold gutter, find and copy. This covers the run response (also when it was cut off, or is a masked login answer; colour only, the text is still shown exactly as it came), the documented response and example, and the body in the approvals list (it was plain text). Viewers do not lint, so a cut-off response shows no error markers. Text that does not start with `{` or `[` stays plain.

## 0.8.0

Big workspaces are fast now, and an AI agent is told how to keep them small.

**Speed (cache).** Before, every request (even `GET /api/agent/info`) re-read and re-parsed every file. Now each file is parsed once and the result is kept by path. What the cache does:
- A file is trusted while its mtime, size and ctime are unchanged. A file stamped within the last 3 seconds (two saves in one millisecond, or a file system that only keeps mtime to 2 s, like FAT and exFAT) is read again and compared by hash; it is parsed only if the bytes differ. An editor that puts the old mtime back is caught by ctime.
- The folder walk is live every time, so added, deleted, renamed and moved files and folders show up on the next request. Entries for files that are gone are dropped.
- A broken file keeps reporting the same problem without being parsed again, and the problem goes away on the next load after it is fixed.
- Cached data is frozen and shared; every load builds new arrays and objects around it, so two callers never get the same mutable object.
- Measured here on Node 24.18 (macOS) with 64 synthetic endpoints, 4 of them about 180 KB (876 KB in all): first load 160 ms, later loads about 1 ms (66 `stat` calls, 0 parsed); `GET /api/agent/endpoints` 166 ms the first time, 1 ms after. The same workspace on the old code took 110 to 155 ms for every load, and 116 to 175 ms for every `GET /api/agent/endpoints` (it also left `.apistack-server.json` behind after Ctrl+C). On a slower machine or Node 20 on Windows the first load is several times longer (650 ms was reported); the cache removes the repeat cost, and `apistack schemas dedupe` removes most of the first one.
- A fresh `apistack info` is a new process, so it always pays the first load. It gets faster only by making the files smaller (dedupe, import). `apistack info --timing` shows time, files looked at, parsed, re-read for a hash check, and endpoints whose `$ref`s were resolved.

**`$ref` to shared schemas.** The endpoint schema always allowed `{ $ref: schemas/<file>.json }` but nothing followed it. Now:
- Works in `request.path_params.*`, `request.query.*`, `request.body.schema`, `responses.*.schema`, and inside shared files (nested refs across files, `#/pointer` into a file, a bare `#/...` meaning the same file). Keys next to `$ref` are laid over the referenced schema.
- Only the collection-relative form `schemas/<file>.json[#/pointer]` is accepted, checked by pattern before any path is built, then by real path inside `collections/<name>/schemas/` (symlinks, `..`, absolute paths, drive letters, URLs are refused).
- A cycle, a missing file, bad JSON, a missing pointer or a refused path is a problem in `apistack info` and the UI naming the endpoint, the field and the ref (a cycle prints its chain). The unresolvable part becomes `{}` so runs still compile.
- Contract validation, learned schema, the endpoint card, search, the run form and `contractValidator` all use the resolved schema. Editing a shared file refreshes every endpoint that uses it on the next load (a per-collection signature of `schemas/`; resolved nodes are shared between endpoints).
- The editor and "Save" use the file as written (`raw`), so saving never writes a shared schema into an endpoint file. `GET /api/ui/endpoint` returns both. Promote refuses on a schema that comes from a shared file and says to edit that file.
- Approval hash (`snapshotHash`): it never covered schemas, only what is sent plus the contract's `path`, `requires_human` and `safety`. So an endpoint gives the same hash with `$ref` or inline, and editing a shared schema does not void approvals (what would be sent is the same). Tested against the old 0.1.x pin.
- A schema that contains itself is not supported: it is reported as a problem. `import openapi` cuts such recursion at the back edge.

**Size warnings.** `apistack info` (CLI, `workspace_info`, the agent API) and Settings, Workspace show a WARNINGS section, apart from problems, when one endpoint file passes 30 KB or all endpoint files together pass 400 KB. Change them with `limits: { endpoint_file_kb, workspace_kb }` in `apistack.yaml`. Warnings do not change the exit code.

**`apistack schemas dedupe [--collection x] [--apply] [--include-verified] [--min-kb n]`.** Moves schemas of at least 1 KB that appear in two or more places of endpoint files into `collections/<name>/schemas/*.json` and puts a `$ref` there. The largest comes first; what is inside a moved schema stays in it. An identical file that already exists is reused. A dry run unless `--apply`. The plan is proved equal in memory (each touched endpoint, with refs followed, is what it was); after writing the real loader runs and the same comparison is repeated, and every file is put back if anything differs. Endpoints marked `human_verified` or `do_not_modify` are never touched, nor are those with `status: verified` unless `--include-verified`; they are listed with their size. Endpoint files are edited in place, so comments survive. Output: before and after size and file count.

**`apistack import openapi <file|url> --collection <name> [--folders by-tag] [--overwrite] [--dry-run]`.** OpenAPI 3.x only (Swagger 2 is refused with a message; not done yet). One draft per operation (`status: draft`, `requires_human: true`, `provenance` with `confidence: low`, `safety` guessed from the method and words like delete or remove; when unsure the more dangerous reading), one file per component schema in `schemas/` shared with `$ref`, folders by first tag, the original saved in `sources/`. The collection's `base_path` is stripped from spec paths; a server path in the spec is only suggested. Existing ids are skipped (listed); `--overwrite` replaces only endpoints that are not marked and not verified. `nullable` and boolean `exclusiveMinimum/Maximum` are rewritten the 2020-12 way. Nothing but the document is read; a URL gets one plain GET. Not done: Swagger 2, remote `$ref`s to other files, parameter `required`, `servers` variables.

**Guidance.** The AGENTS.md block, `apistack guide` and `agent.md` now say: prefer `import openapi`; share schemas with `$ref` and give the full syntax with an example; keep an endpoint file under 30 KB; run `apistack info` and fix every problem and warning before finishing; fix size with `schemas dedupe`; shorten a schema only with the human's agreement and say so in `notes` with `confidence: low`. Run `apistack agents` in an existing workspace to refresh the block.

**Also.** Ctrl+C or a plain kill of `apistack serve` now removes `.apistack-server.json` (it used to stay behind pointing at a dead port).

## 0.7.2

- The left list is indented as a tree: folders and the endpoints beside them start exactly one level (14px) in from their collection, and every deeper level adds the same 14px, in the wide layout and in the phone drawer alike. Before, the collection row was pushed right by its drag grip, so its folders sat to the left of it. The pinned group lines up with the folders.
- The Response viewer shows the response exactly as the server sent it (spacing, key order and number spelling untouched) instead of re-indenting it; use Format when you want it laid out. When something in a response is masked (a token), only the masked copy exists and it is shown compact. The exact text goes only to you, never to the run files the agent reads. Note: the watch eye works per line, so on a one-line response press Format first.
- The Response viewer has the Format button the Payload editor has. It also formats a response that was cut at the size limit (which is not valid JSON, so it could not be pretty-printed before), keeping numbers and strings as written.

## 0.7.1

- The environment URL in the collection bar is no longer cut off at a fixed width. It shows in full when there is room and is shortened with an ellipsis only when the row is full (the full text is in its tooltip). It never makes the bar taller, so the page below does not jump when you switch environment.

## 0.7.0

- Drag an endpoint in the left panel onto a folder to move it there, or onto its collection name to move it to the top level. The target is outlined while you drag. A move stays inside its own collection: another collection's name or folders do not accept it. Pinned endpoints can be dragged too (the pin stays).
- Each folder row has a `...` menu (New endpoint here, New subfolder here, Delete folder), so Delete is not next to the `+`. Clicking a folder only opens or closes it; there is no folder page in the centre panel yet.
- Delete a folder together with what is in it (any depth). The confirmation names the endpoint and folder counts and lists the ids; the files move to `.trash` and nothing else is touched. It is all or nothing, and refused when a login profile or a flow uses one of the endpoints, or when the folder holds anything that is not an endpoint file.
- The login-status dot of a collection now sits at the right edge of its row.
- Moving is also in Edit: the Folder field moves the endpoint when you Save (this is the way to move without a mouse, or on touch where dragging does not work).

## 0.6.0

- Collections have a free-text name you can change anytime. New collection takes a Name (any characters, spaces and accents included) and makes the Id from it (the folder name, lowercase, no spaces; you can type your own). Details has a Name field, which is the rename.
- The Id is fixed on purpose: it is the folder and the key for logins in your keychain, flows (`collection/endpoint`), runs and approvals. Renaming the name changes only the label, so a collection that is logged in stays logged in. The sidebar, the collection bar, dialogs and toasts show the name; the id shows in the tooltip and in Details. Search matches both.
- `collection.yaml` gets an optional `title`. A collection without one still shows its `name`.
- Not supported: renaming the id (the folder) itself.

## 0.5.0

- Pin an endpoint to the top of its collection: a pin button on each sidebar row (on hover or focus for a mouse, always on touch, and always while pinned) and a pin button beside the endpoint title. Pinned endpoints sit in a "Pinned" group above the folders, flat and A to Z by id whatever folder they live in. Unpinning returns the endpoint to its own folder, because the folder is where the file is.
- Endpoints and folders are now sorted A to Z (numbers in order, so v2 comes before v10) inside every collection and folder.
- Pins are kept in this browser per workspace, like folds and the selected endpoint, and a pin on a deleted endpoint is dropped.

## 0.4.0

- Folders inside a collection. Endpoint files in subfolders of `endpoints/` (up to 4 levels) are now loaded; before, they were silently ignored. The folder comes from where the file sits and is not part of the id, so moving an endpoint never affects flows, runs or logins. Ids must be unique across the whole collection, and a duplicate in two folders is reported.
- Sidebar: folders are collapsible rows inside a collection (folders first, then endpoints). New folder and New endpoint in a folder buttons; an empty folder can be deleted. A search opens the folders that hold a match.
- New endpoint has a Folder field (existing folders as buttons, or type a new name), and Edit has a Folder field that moves the endpoint.
- Folder names are checked on the server: lowercase letters, digits, `-` and `_`, no `..`, absolute paths or backslashes. Dot-folders and symlinks are skipped.
- Not yet: renaming a folder, and dragging endpoints between folders (use Edit, Folder).

## 0.3.4

- The browser tab icon now follows the chosen skin and light or dark mode (and any accent you customised): the top pill takes the accent colour and the other two the muted colour, like the logo in the header. It was a fixed green before.

## 0.3.3

- Logging in (Run on a login endpoint, or Log in in the bar) now shows the server's answer in the Response panel: status, time and the body. With the system keychain the token and every known secret are masked by value, so it stays hidden under any key name. When the tool holds the token itself (unlocked encrypted file, or session-only) the token is shown, as the reveal button already allows; the reveal is written to the audit log and that result is not kept in this browser. Typed fields stay masked. A rejected login shows its error body, and when no token is found at `token_extract.path` the message says so and the masked response shows where the token is.
- The login answer is for you only: it is never written to run history, learned schemas or watches, which the agent can read.

## 0.3.2

- The Delete endpoint button moved to the end of the page in Edit, at the right, away from Save and Cancel.

## 0.3.1

- Fix: logging in failed on Windows with "longer than the platform limit of 2560 chars" when the token (a long JWT, or with a refresh token) did not fit one Credential Manager entry. The keychain store now splits long values over several entries and reads them back whole; short values are stored as before.
- Run on a login endpoint now logs in with the typed fields (the same as Log in in the bar). The token goes to the token store and no response is shown or kept, and the typed password is cleared afterwards. Run stays disabled until a login profile uses the endpoint.

## 0.3.0

- New endpoint dialog: choose the request body (none, JSON, multipart or urlencoded form) and tick "This is a login endpoint" to start from a login template (`role: login`, username and password fields, a 200 response). It can also add the collection's login profile when the collection has none.
- Per-endpoint path prefix: an endpoint can set `base_path` to `""` (no prefix) or its own prefix instead of the collection's. In Edit this is the "Path prefix" control. Fixes a login that sits outside the versioned prefix.
- Edit now has a Role control (none, login, refresh, logout).
- Delete endpoint: a Delete button in Edit moves the file to `.trash` in the workspace. It is refused while a login profile or a flow uses the endpoint. Run history, learned schemas and logins are not touched.

## 0.2.0

- Form request bodies: an endpoint whose `content_type` is `multipart/form-data` or `application/x-www-form-urlencoded` is now sent as a real form (the boundary is generated at send time). JSON bodies are unchanged. This also works for login endpoints.
- The Payload section shows one input per schema field for a form body instead of raw JSON. Fields with `format: password`, `writeOnly`, or a password-like name are hidden as typed and never kept in the browser.
- Secrets in a form: values of `format: password` / `writeOnly` fields are masked in run history, approval views and learned data, and an agent cannot send a value for them. The approval hash covers the ordered fields and contains no boundary.
- Clicking a body row in the schema table focuses that field's input.
- Not supported yet: file fields, several files, nested values in a form.

## 0.1.1

- `apistack init` now writes `AGENTS.md` into the workspace, so any AI tool pointed at the folder knows what the tool is, what to read first and the rules it must follow. `apistack agents` refreshes it (text you wrote outside the managed block is kept).
- `apistack guide` prints the full working guide, `apistack schema <kind>` prints a file's JSON Schema, and the MCP server has a `get_guide` tool.

## 0.1.0

First public version.

- Workspace of YAML endpoints, flows and login profiles with JSON Schema contracts.
- Web UI: collections, endpoint view and edit, request editor, learned schema with Promote, per-collection login, held run results.
- Human approval gate between agents and the API; agents never log in or see credentials.
- Watch panel (response values to reuse) and Variables (static, GUID, random string, random number, timestamp; global or per environment).
- Themes: Matcha (default), Ocean, Honey, Mono, Neon, each in dark and light.
- MCP server, read-only CLI, workspace initialiser; installs and updates through klambox.
