# @openanalyticsevents/proto

The OAE model as generated TypeScript (protobuf-es), from the protobuf definitions under `spec/proto/`. `just generate` writes `src/gen` from the repository root; the code is committed, never edited by hand, and `just generate-check` fails when it is stale.

The clients do not import it at run time: a message's JSON is built by `@openanalyticsevents/model` and the clients from plain values, because the protobuf JSON mapping drops unknown fields and loses integers above 2^53 in open objects ([ADR-007](../../../../docs/adr/ADR-007-domain-model.md)). The model package uses the types in its tests, to check that every field of the model has a counterpart. `src/gen/buf/validate` is the generated Protovalidate definitions, which the generated code refers to.
