# OAE mapping to OpenTelemetry (non-binding)

Where each OAE call and field would go in an OpenTelemetry log record with an event name. This document is not binding and no code implements it in milestone M1: it exists so that fields that would map badly are found while they are cheap to change.

Sources: the OpenTelemetry log data model and semantic conventions at <https://opentelemetry.io/docs/specs/semconv/>. Attribute names below are taken from the registry; none is invented here. Statuses were read from the registry on 2026-12-10. Entries change status (development, stable, deprecated), so **re-check every name at implementation time** and keep the status column current.

## Record per call

One OAE message becomes one log record whose `EventName` is the call. The identifiers stay out of attributes (see [Privacy](#privacy)).

| OAE | OpenTelemetry log record | Registry status |
|---|---|---|
| `type` | `EventName`: `oae.identify`, `oae.track`, `oae.page`, `oae.screen`, `oae.group`, `oae.alias` | `EventName` is part of the log data model; the names are ours |
| `event` (track) | attribute `oae.event.name`, the name exactly as sent | ours (`oae.` prefix, as in the engineering spec's collector spans) |
| `messageId` | attribute `cloudevents.event_id` | development |
| `timestamp` | `Timestamp` | log data model |
| `sentAt` | attribute `oae.sent_at` | ours |
| received time (receiver's) | `ObservedTimestamp` | log data model |
| `context.traceparent`, `context.tracestate` | the record's `TraceId`, `SpanId`, `TraceFlags`, `TraceState`; never attributes or body | log data model |
| `context.sessionId` | attribute `session.id` | development |
| `context.page.path` (and full address) | attributes `url.path`, `url.query`, `url.scheme`, `url.full`, `url.domain` | stable; `url.domain` is development |
| `context.referrer` | no URL attribute for a referrer: kept in `Body.context.referrer` | gap |
| `context.userAgent` | attribute `user_agent.original` | stable |
| `context.os.name`, `context.os.version` | attributes `os.name`, `os.version` | development |
| `context.device.id`, `context.device.manufacturer`, `context.device.model` | attributes `device.id`, `device.manufacturer`, `device.model.name` | development; `device.id` is sensitive and opt-in |
| `context.network` | attribute `network.connection.type` | development |
| `context.locale` | attribute `browser.language` for browser events, else `Body.context.locale` | development; no general locale attribute |
| `context.consent` | attribute `oae.consent`: the categories consented to, as a string array | ours |
| `context.oae.specVersion` | attribute `oae.spec_version` | ours |
| `properties` (track, page, screen) | `Body`: a key-value map of the properties under the key `properties` | log data model |
| `traits` (identify, group) | `Body`, under the key `traits` | log data model |
| `name`, `category` (page, screen) | `Body`, under the keys `name` and `category` | log data model |
| `integrations` | `Body`, under the key `integrations` | log data model |

The slug the receiver derives from `event` is a registry concept and has no place here; `eventname`-style routing is a CloudEvents concern.

## Gaps

| Field | Why there is no target | What a collector does instead |
|---|---|---|
| `userId`, `anonymousId`, `groupId`, `previousId` | Direct identifiers. `user.id` (development; `enduser.id` is deprecated) would put a person's identity into telemetry, where the engineering spec forbids it (`oae.*` and span attributes never carry them) | Nothing: identity stays in `data`. Join on `partitionkey` in the analytics store only |
| `writeKey` | A credential | Never sent to telemetry |
| `context.ip` | Personal data, and `client.address` describes a network peer, not a subject | Dropped, as in `data` by default |
| `context.timezone` | The registry has no time-zone attribute for a user | Kept in `Body.context` |
| `context.library.name`, `context.library.version` | No registry attribute for "the analytics library that sent this"; `telemetry.sdk.*` names the OpenTelemetry SDK, not ours | `oae.library.name`, `oae.library.version` as ours, or `Body.context.library` |
| `context.app`, `context.device` keys others than those above, and any other free `context` key | No stable registry attribute | `Body.context`, verbatim, minus the keys hoisted into attributes |
| `sentAt` skew (`sentAt − timestamp`) | A duration without a convention | `oae.sent_at` lets a reader compute it |

## Privacy

The engineering spec's rule for the collector's spans holds for any telemetry made from OAE messages: **no direct identifier in an attribute**. Attributes are low-cardinality metadata that exporters copy into headers and indexes; the body is where property values, which may be personal data, belong, and where the collector's privacy controls (`pii_action`, consent) can act before anything is exported.

## Trace correlation

`context.traceparent` is the trace context of whatever produced the event: a browser's, a server framework's, or a helper's. A collector that emits these records uses it as the record's context and its own request span *links* to it instead of adopting it as a parent, as the engineering spec says for publish spans.

## What a library could do instead

An OAE library that wants OpenTelemetry rather than HTTP could encode each call as such a log record and send it over OTLP. That is a second binding ([`bindings/`](../bindings/)), to be planned when someone needs it; the model does not change.
