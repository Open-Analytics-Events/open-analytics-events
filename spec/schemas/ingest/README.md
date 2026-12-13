# Ingest schemas, format 1.0

JSON Schema 2020-12 schemas for what a receiver accepts on `/v1/*`: one per call, plus a batch. They validate the message as sent ([model](../../model.md), [binding](../../bindings/http-json.md)), before any mapping, and are separate from the collector's core schemas over `data`.

| File | Validates |
|---|---|
| [context.schema.json](context.schema.json) | `context`, with the OAE-defined keys |
| [common.schema.json](common.schema.json) | the fields every message may carry |
| [identify.schema.json](identify.schema.json) … [alias.schema.json](alias.schema.json) | one message of that call, with `type` fixed to the call; on `/v1/<call>` and as a batch item |
| [batch.schema.json](batch.schema.json) | the body of `/v1/batch` |

Generated: `just generate` writes every file here from the protobuf definitions of [`spec/proto`](../../proto/) (ADR-007); `just generate-check` fails when one is stale or edited by hand. The constraints and their `x-oae-rule` annotations come from the Protovalidate rules and the `oae.v1` options of the `.proto` files.

Notes for a validator:

- Compile with a 2020-12 validator in strict mode, with the `date-time` format asserted (`ajv-formats`). `format: date-time` means RFC 3339.
- Every constraint that belongs to a rule carries the annotation `x-oae-rule` with the rule's id (or several, space-separated). The annotation is not a validation keyword; register it before compiling in strict mode. A TCK case for an invalid message names the rule and the pointer its error must have.
- Unknown fields at the top level of a message and in `context` are allowed (`M-context-open`; see `docs/OPEN_QUESTIONS.md`).
- `$id` values are relative file names so the set resolves offline; a registry may publish them under an absolute base later.
- `context.traceparent` and `context.tracestate` are only checked to be strings here: the engineering spec says an invalid value is ignored, never a reason to reject. `M-trace-context` is a rule on OAE libraries.
