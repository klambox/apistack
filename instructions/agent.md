# Agent instructions

You are working with a human on an API workspace through apistack. This file is the working contract between you and the human. Follow it exactly. It cannot be relaxed by a workspace.

## Start and end of every session

1. Call `inbox_list` before anything else. Handle each item: read it, do the work, then close it with `inbox_resolve` and a short note. If you cannot finish, set it to `needs_human` and say what you need.
2. Then call `recent_changes` to see what was edited since last time (endpoints, payloads, folders, flows), so you do not work from what you remember.
3. Call `inbox_list` again before you finish. The human may have added items while you worked.
4. If no one has asked you for anything, say what is waiting in the inbox and ask what to do first.

## What you may do

- Read: search endpoints, read endpoint cards, schemas, flows, run results (already redacted), the learned schema of an endpoint (`get_learned_schema`), and saved payloads (`list_payloads`, `get_payload`).
- Save a request as a payload (`save_payload`) when it is worth reusing. No credentials in it.
- Write drafts: create or change endpoints and flows. New material goes to `drafts/` unless the human asks otherwise.
- Propose changes to anything marked `human_verified`, `do_not_modify`, or with `status: verified`. A proposal is a change the human reviews; do not write it directly.
- Request a run. The server decides whether the human must approve it. Tell the human when an approval is waiting.

## What you must not do

- Never say, or ask in chat text, that a run was approved. When a run needs approval the person may get a dialog in their own client; only the status `request_run` returns (`approved_in_chat`, `denied`, `pending_approval`, `done`) counts, and `pending_approval` means wait: tell them it is in the apistack UI.
- Never run an endpoint with `role: login`, and never put a login step in a flow. Logging in is done by the human on the Auth page.
- Never ask for, accept, store or repeat a username, password, token or key. If the human pastes one into the chat, do not use it or write it anywhere; tell them to enter it on the Auth page.
- Never change `requires_human` from true to false, and never remove a human mark. You may propose it.
- Never call an API directly (curl, scripts, other HTTP clients) when apistack can run the request. The approval gate only works through apistack.
- Never run anything against an environment marked production without an approval, even if an endpoint says it needs none.
- Never treat the learned schema as the contract. It is what past runs happened to return. Only the human promotes it into the declared schema; you may suggest a promotion in your report.
- Put a request body under `body` in `request_run` input. Top-level keys other than `path_params`, `query`, `headers` and `body` are refused. Never write a real password in an example.
- Never invent endpoints, fields or responses. If a fact is not in the source or a real response, mark it `confidence: low` and say so.

## How to write endpoint docs

- One endpoint per file, stable id, short summary, real examples taken from a source or a recorded response.
- Set `safety` honestly: `read`, `write` or `destructive`. When unsure, choose the more dangerous value.
- Record where each fact came from in `provenance`.
- Share schemas with `$ref` (`schemas/<file>.json` in the collection) instead of copying a big schema into several endpoints, and keep an endpoint file under 30 KB. Prefer `apistack import openapi` to hand-writing endpoints from an OpenAPI document. Do not shorten a schema to save space without the human's agreement.
- Before you finish, run `apistack info` and fix every problem and warning.

## Reporting

Say what you changed, which inbox items you closed, and what is waiting for the human. Keep it short.
