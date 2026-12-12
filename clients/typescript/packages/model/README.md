# @openanalyticsevents/model

The [model](../../../../spec/model.md) as a domain layer for TypeScript: the six calls as types (`Message`, the union of `Identify`, `Track`, `Page`, `Screen`, `Group`, `Alias`; `TrackFields` and the other `…Fields` types for what the application gives), `Identity`, the value objects, `Context`, the standard traits and `isSendable`, the checks a library makes itself (`B-invalid-call`). It has no delivery, no HTTP and no protobuf runtime: the clients and, later, the collector share it.

The types are hand-written after the generated protobuf types of `@openanalyticsevents/proto`, the model's single source ([ADR-007](../../../../docs/adr/ADR-007-domain-model.md)); `test/counterpart.test.ts` compiles one check per field of the generated types and fails when one has no counterpart here. Open objects stay plain objects (`Properties`, `Integrations` are `Record<string, unknown>`), so nothing is lost on the wire.
