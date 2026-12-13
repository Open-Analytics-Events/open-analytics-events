# CloudEvents 1.0 mapping

Normative mapping from an accepted OAE ingest message to a [CloudEvents 1.0](https://github.com/cloudevents/spec/blob/v1.0.2/cloudevents/spec.md) event in JSON format.

Every rule has a stable id (`CE-…`). Each rule is exercised by a receiver case in the [TCK](../tck/README.md) or listed in [gaps.json](../tck/gaps.json).

## Envelope attributes

Every accepted message becomes one CloudEvents 1.0 event.

| Attribute | Value | Rule |
|---|---|---|
| `specversion` | `"1.0"` | `CE-specversion` MUST be `"1.0"`. |
| `id` | `messageId` | `CE-id` MUST be the message's `messageId`, or a generated UUIDv7 when the client sent none. |
| `source` | `urn:oae:{sourceId}` | `CE-source` MUST be `urn:oae:{sourceId}`, where `sourceId` comes from the write key's source. |
| `type` | versioned event type | `CE-type` See [Type naming](#type-naming). |
| `time` | corrected client time | `CE-time` MUST be `receivedAt - (sentAt - originalTimestamp)` when both `sentAt` and `timestamp` are present, else `receivedAt`. The result MUST NOT be later than `receivedAt` (cap at `receivedAt`). MUST be formatted as RFC 3339, UTC, millisecond precision. |
| `datacontenttype` | `"application/json"` | `CE-datacontenttype` MUST be `"application/json"`. |
| `dataschema` | registry URI | `CE-dataschema` MUST be the registry URI of the validating schema for the six core calls and for planned `track` events, and MUST be absent for unplanned `track` events. |
| `subject` | *(absent)* | `CE-subject` MUST NOT be set. No direct identifier (`userId`, `anonymousId`, `groupId`) may appear in any envelope attribute. |
| `partitionkey` | keyed pseudonym | `CE-partitionkey` MUST be the first 32 lowercase hex characters of `HMAC-SHA256(secret, userId if present, else anonymousId)`. |
| `eventname` | `event` | `CE-eventname` MUST be `event`, exactly as sent, on `track` events, and MUST be absent on all other calls. |
| `sessionid` | `context.sessionId` | `CE-sessionid` MUST be `context.sessionId` when present (copied, not moved) and absent otherwise. |
| `traceparent`, `tracestate` | W3C Trace Context | `CE-trace-context` MUST be hoisted to envelope attributes when valid W3C Trace Context (HTTP header beats body on single-call endpoints; item `context` only on `/v1/batch`; invalid values ignored) and MUST be removed from `data.context`. |

- `CE-extension-names`: Extension attribute names MUST consist only of lowercase ASCII letters and digits (`[a-z0-9]`) and be at most 20 characters long.

## The `data` object

- `CE-data`: `data` MUST carry every ingest field except those hoisted into the envelope or used only for authentication:
  - `userId`, `anonymousId`, `groupId`, `previousId`: as received.
  - `event`, `name`, `category`: as received (`event` is also copied to `eventname`).
  - `properties`, `traits`, `context`, `integrations`: as received, minus `context.traceparent`, `context.tracestate` and, unless the source enables IP retention, `context.ip`.
  - `originalTimestamp`: from ingest `timestamp` only; a field of that name sent by the client MUST be dropped.
  - `sentAt`: from ingest `sentAt`.
  - `receivedAt`: collector clock at request arrival (RFC 3339, UTC, millisecond precision).
  - MUST NOT include `messageId` (becomes `id`), `type` (becomes part of `type`), `timestamp` (becomes `time` and `originalTimestamp`), or `writeKey` (authentication only).
- `CE-numbers`: Numbers in `properties`, `traits`, and `context` MUST pass through with their exact numeric values as sent (no rounding, stringification, or type coercion).

## Type naming

- `CE-type`:
  - `identify`, `page`, `screen`, `group`, `alias`: `{typePrefix}.{call}.v{major}` (for example `com.example.oae.identify.v1`).
  - `track` (planned): `{typePrefix}.track.{slug}.v{major}` (for example `com.example.oae.track.order_completed.v1`).
  - `track` (unplanned): `{typePrefix}.track.unplanned.v1`. The slug `unplanned` is reserved.

### Slug algorithm

- `CE-slug`: Given an event name:
  1. Normalize with Unicode NFKD and delete combining marks (`\p{M}`).
  2. Lowercase it.
  3. Replace every run of characters outside `[a-z0-9]` with one `_`.
  4. Trim leading and trailing `_`.
  5. If the result is empty, reject the message with code `invalid_event_name`.
  6. If the first character is a digit, prefix `e_`.
  7. Truncate to 64 characters, then trim a trailing `_`.

### Major version selection

- `CE-major-selection`: When multiple majors exist for a planned event, the receiver MUST try the newest `active` major first, then older `deprecated` majors not past their `sunset` date. The first schema that accepts the message decides the `type` major and `dataschema` URI.

## Round-trip property

- `CE-round-trip`: For any valid message `m`, `toIngest(fromIngest(m))` MUST deep-equal `canon(m)`, where `canon` removes `writeKey`, a client-sent `originalTimestamp`, `context.ip`, `context.traceparent` and `context.tracestate`, adds `receivedAt`, and ignores a generated `messageId`.
