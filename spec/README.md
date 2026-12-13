# OAE format, version 1.0

This directory is the open format of Open Analytics Events (OAE). A library author needs only `spec/` to write a conforming client; the later collector is checked against the same documents.

| Document | Layer | Answers |
|---|---|---|
| [model.md](model.md) | Model | What the six calls mean: fields, identity, privacy and format version, independent of encoding |
| [traits.md](traits.md) | Model | The standard user and group traits, with types and privacy classes |
| [bindings/http-json.md](bindings/http-json.md) | Binding | How a call is encoded and sent over HTTP with JSON, and how a client delivers and retries |
| [proto/](proto/) | Model, as code | The protobuf definitions everything else is generated from (ADR-007) |
| [schemas/ingest/](schemas/ingest/) | Schema | Machine-checkable shape of every call and of a batch, generated from `proto/` |
| [mappings/cloudevents.md](mappings/cloudevents.md) | Mapping | Normative mapping from an accepted ingest message to a CloudEvents 1.0 event |
| [mappings/opentelemetry.md](mappings/opentelemetry.md) | Mapping (non-binding) | Where each call and field would go in an OpenTelemetry log record |
| [tck/](tck/) | Conformance | The cases of the Technology Compatibility Kit and the adapter contract a runner uses |

## Reading the rules

- MUST, MUST NOT, SHOULD and MAY follow RFC 2119.
- Every rule has a stable id in the text: model rules are `` `M-…` ``, binding rules `` `B-…` ``, CloudEvents mapping rules `` `CE-…` ``. A case in the TCK names the rules it exercises.

## Versions

The format version is `1.0`. A revision that does not change what a receiver must reject keeps the version; a breaking change moves the endpoint to `/v2` and gets the version `2.0` (see [Format versioning](model.md#format-versioning)). The TCK carries its own version in [tck/tck.json](tck/tck.json).
