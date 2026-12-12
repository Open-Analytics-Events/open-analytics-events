# @openanalyticsevents/modelgen

The generators of the model ([ADR-007](../../../../docs/adr/ADR-007-domain-model.md)), run by `just generate` and `just generate-check` from the repository root:

- Buf (1.76) with protobuf-es (2.17) writes `@openanalyticsevents/proto` (`spec/buf.gen.yaml`), including the Protovalidate definitions the generated code refers to.
- `src/json-schema.ts` writes the ingest schemas of `spec/schemas/ingest/` from the compiled definitions: the types, the Protovalidate rules, the rule ids of the `oae.v1` options (`spec/proto/oae/v1/annotations.proto`) and the comments.
- protoc (37, from mise) writes the Java types of `oae-proto`, fed with the descriptor set Buf compiles.

`src/cli.ts check` runs the generators into `work/tmp/model/check` and compares the result with what is committed, so `just verify` fails on a stale file or a hand edit. Its tests compare the generated schemas with the TCK message cases and `spec/traits.md` with the definitions.
