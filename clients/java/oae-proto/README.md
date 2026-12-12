# OAE proto (Java)

The OAE model as generated Java: protoc's output for the protobuf definitions under `spec/proto/`, in the package `io.openanalyticsevents.oae.v1`. `just generate` writes it from the repository root; the code is committed and never edited by hand, and `just generate-check` fails when it is stale.

The module exists so that the collector and tools can use the model as protobuf types, and so that a test can check the hand-written domain module (`oae-model`) against the definitions. The client libraries do not depend on it: they send JSON that the domain module builds itself, because the protobuf JSON mapping drops unknown fields and loses integers above 2^53 in open objects ([ADR-007](../../../docs/adr/ADR-007-domain-model.md)).
