# Task: enrich a draft endpoint

Input: a draft endpoint produced by an importer (structure is reliable, prose may be missing) and the raw source it came from.

Do:
- Write `summary` (one line) and `description` (what it does, when to use it, side effects).
- Fill missing response codes only when the source states them.
- Set `safety` from the method and the described side effects. Prefer the more dangerous value when unsure.
- Add `tags` that group the endpoint with related ones in the collection.
- Set `provenance.confidence` to low, medium or high based on how complete the source was.

Do not:
- Invent fields, status codes or examples that the source does not contain.
- Change `requires_human`, `role` or any human mark.
- Include real hostnames, credentials or personal data in examples; use placeholders.

Output: the endpoint YAML only, valid against `schemas/endpoint.schema.json`.
