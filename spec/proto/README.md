# OAE model, as code

The protobuf definitions of the [model](../model.md): the source of the ingest schemas and of the TypeScript and Java types (ADR-007). Change them here, never in the generated files, then run `just generate`; `just generate-check` fails when generated output is stale.

| File | Holds |
|---|---|
| `oae/v1/annotations.proto` | The options of the generator next to the [Protovalidate](https://buf.build/bufbuild/protovalidate) rules: the rule ids of the model (`oae.v1.field_rules`, `required_rules`, `message_rules`), whether unknown fields are allowed (`open`), and a JSON Schema `format` (`schema_format`) |
| `oae/v1/common.proto` | `CommonFields`: the fields every message may carry and the ones several calls share, as the definitions the schemas refer to |
| `oae/v1/context.proto` | `Context` and its reserved `OaeContext` |
| `oae/v1/<call>.proto` | One message per call |

Rules of the definitions:

- A message's first comment paragraph is the title of its schema, the rest its description; a field's comment is the field's description.
- Field names are protobuf's lower snake case; the JSON name (`messageId`) is the wire name, and the generated schemas use it.
- Every field is `optional`, so that Protovalidate's `required` can say which fields a call needs.
- The wire stays the [HTTP/JSON binding](../bindings/http-json.md): the protobuf JSON mapping is not used to encode messages, because it drops unknown fields and loses large integers in open objects. Open objects (`properties`, `traits`, `integrations`) are `google.protobuf.Struct` in the definitions and plain objects on the wire.

`buf.yaml` names the workspace and the Protovalidate dependency; `buf.gen.yaml` the TypeScript plugin. Java comes from protoc itself, run by `just generate` on the descriptor set Buf compiles.
