# OAE binding: HTTP and JSON

This binding says how the [model](../model.md) is encoded and sent with HTTP, what a receiver answers, and how an OAE library delivers, retries and gives up. The shape of each body is in the [schemas](../schemas/ingest/). Binding rules have ids that start with `B-`; every requirement carries its id, and a line that says MUST names at least one.

## Encoding

- A message is encoded as one UTF-8 JSON object. A field of the model has the same name in JSON.
- An instant is written as an RFC 3339 date-time string (`timestamp`, `sentAt`) (`B-instants`). A library SHOULD write it in UTC with millisecond precision, as `2026-12-10T11:14:03.120Z`.
- A library that can set headers SHOULD send trace context as the `traceparent` and `tracestate` headers rather than in `context`.
- Numbers are JSON numbers; an object is a JSON object; a string is a JSON string.
- A request body is at most 32 KB (32 768 bytes) per message and 500 KB (512 000 bytes) in total, unless the receiver is configured with other limits (`B-limits`). The receiver answers 413 to larger input. A library MUST NOT send a message it knows to be over the message limit, and MUST drop it with the report `too_large` (`B-limits`); it counts the UTF-8 bytes of the encoded message, `sentAt` included, or an upper bound of them. A library MUST keep each request body within `maxRequestBytes` by putting the oldest messages that fit in it and leaving the rest queued (`B-limits`); a message that cannot fit even alone is `too_large`.

## Endpoints

| Method and path | Body | Use |
|---|---|---|
| `POST /v1/identify`, `/v1/track`, `/v1/page`, `/v1/screen`, `/v1/group`, `/v1/alias` | one message | foreign senders and simple libraries |
| `POST /v1/batch` | `{ "batch": [message, …], "sentAt"?, "context"?, "writeKey"? }` | every message of one request |
| `OPTIONS /v1/*` | none | CORS preflight, answered from the source's list of allowed origins |
| `GET /healthz`, `GET /readyz` | none | liveness and readiness |

On a single-call endpoint `type` is implied by the path: a `type` in the body MUST equal the path's call, or the receiver rejects the request (`B-type-path`). The receiver sets `type` from the path before it checks the message against its [ingest schema](../schemas/ingest/), which requires it. In a batch every item MUST carry its own `type` (`B-batch-types`). A receiver merges a top-level `sentAt` or `context` into items that lack them; an OAE library MUST write every field on each item and send only `batch` (and `writeKey` when that carries the credential) at the top level, so that items are self-contained (`B-batch-items`).

An OAE library MUST send every message through `/v1/batch`, with one or many items (`B-library-endpoint`). That gives one code path, and a request with one item is a batch of one.

Within one request, a library MUST keep the calls in the order the application made them (`B-order`); an `alias` that follows an `identify` then arrives after it. Across requests, it SHOULD keep that order too (see [One request at a time](#delivery)).

## Authentication

The credential is the source's **write key**. A request MUST carry it in one of two ways (`B-auth`):

1. HTTP Basic authentication, with the write key as the user name and an empty password (`Authorization: Basic base64(writeKey + ":")`).
2. A `writeKey` field in the body: in the message on a single-call endpoint, next to `batch` in a batch body.

A library MUST send the credential one way per request and MUST NOT send it in a header of its own (`B-auth`). A browser library, which cannot set headers on a beacon, uses the body. An unknown key is answered with 401.

## Content types

A receiver MUST accept a JSON body sent as `application/json` and MUST accept the same body sent as `text/plain` (`B-content-types`); browser libraries use the second to send without a CORS preflight, including with `navigator.sendBeacon`. A library MUST encode the body as JSON in both cases (`B-content-types`). Which it uses is a configuration option; the default of an OAE library SHOULD be `application/json`.

## Responses

| Status | When | Body |
|---|---|---|
| 200 | every message accepted | `{ "success": true }` |
| 200 | a batch with some items rejected | `{ "success": true, "rejected": [{ "index": 2, "code": "schema_violation" }] }` |
| 422 | the one message of a single-call endpoint was rejected | RFC 9457 `application/problem+json` with `errors: [{ "pointer": "/properties/revenue", "message": "…" }]` |
| 400 | malformed JSON, or a missing required field in the request itself | problem+json |
| 401 | unknown write key | none |
| 403 | an `Origin` the source does not allow | none |
| 413 | over a limit | none |
| 408 | the receiver gave up reading the request | none |
| 429 | the receiver asks the client to slow down | none; SHOULD carry `Retry-After` |
| 5xx | the receiver or a sink failed | none; 503 SHOULD carry `Retry-After` |

`index` in `rejected[]` is the item's position in `batch`, from 0 (`B-rejected`). `code` is a reason code from the engineering spec (`invalid_shape`, `type_mismatch`, `invalid_event_name`, `unplanned_event`, `schema_violation`).

## Client delivery

These are the rules an OAE library follows. Each default is a configuration option with the name in the table.

| Option | Default | Rule |
|---|---|---|
| `maxBatchSize` | 20 messages | `B-batching` |
| `flushIntervalMs` | 5 000 ms | `B-batching` |
| `maxQueueSize` | 1 000 messages | `B-queue` |
| `maxMessageBytes` | 32 768 | `B-limits` |
| `maxRequestBytes` | 512 000 | `B-limits` |
| `maxRetries` | 5 | `B-retry` |
| `retryBaseDelayMs` | 1 000 | `B-backoff` |
| `retryMaxDelayMs` | 30 000 | `B-backoff` |
| `closeTimeoutMs` | 10 000 | `B-close` |

### Batching

A library queues calls and sends a request when the queue holds `maxBatchSize` messages or when `flushIntervalMs` has passed since the oldest message still in the queue was added (`B-batching`). The interval is not restarted by later calls. An explicit `flush` sends what is queued without waiting (`B-flush`). One request holds at most `maxBatchSize` messages (`B-batching`).

### Calls that cannot be sent

A call MUST NOT raise an error to the application because its message cannot be sent (`B-invalid-call`). A library MUST NOT send a message that lacks a field its call requires, has neither `userId` nor `anonymousId`, has an empty `userId`, `anonymousId`, `groupId` or `previousId`, has an `event` that is empty or over 200 characters, or has a `context`, `traits`, `properties` or `integrations` that is not an object; it MUST drop it with the report `invalid` (`B-invalid-call`). Everything else is the receiver's to judge. The dropped message still takes a `messageId`, so that the report can name it.

### Queue

The queue holds at most `maxQueueSize` messages. When it is full, a new call MUST displace the oldest message, which is dropped with the report `queue_full` (`B-queue`).

### Consent

A library MAY wait for the application to record the user's consent. While it waits it MUST NOT send a message, and keeps each in the queue (`B-consent`). When consent is refused, the messages held and those of later calls MUST be dropped with the report `no_consent`, and a failed request is not retried (`B-consent`).

### One request at a time

A library MUST have at most one request in flight (`B-one-request`); calls that arrive meanwhile are queued. When a request settles, the queue is judged again by the batching rule, with its interval still measured from its oldest message.

### Retries

A failed attempt is retried when the failure is any of (`B-retry-status`):

- a network error, or a response that cannot be read;
- status 408, 429 or any 5xx.

Any other 4xx response MUST NOT be retried (`B-no-retry`): the request was understood and refused. The messages of such a request are dropped with the report `rejected` for 400 and 422, and `failed` for the rest (401, 403, 404, 413 and others). An item listed in `rejected[]` of a 200 response MUST NOT be retried either (`B-no-retry`): it is dropped with the report `rejected`, and the other items are delivered.

A library retries at most `maxRetries` times after the first attempt (`B-retry`). When the last retry fails too, the messages are dropped with the report `retries_exhausted`.

A retry MUST resend the same request, with the same `messageId` on every message and the same `sentAt` (`B-retry-same-request`): a receiver that saw the first attempt can then drop the duplicate.

### Backoff

Before retry number *n* (1-based) a library waits `random × min(retryMaxDelayMs, retryBaseDelayMs × 2^(n−1))`, where `random` is uniform in [0, 1) (`B-backoff`). A `Retry-After` header on a 429, 503 or 408 response replaces that delay: the library MUST wait the header's number of seconds, or until its HTTP-date, neither sooner nor, because of `retryMaxDelayMs`, shorter (`B-retry-after`). A header it cannot parse is ignored.

### Closing

`close` stops accepting calls: a later call is not sent and MUST be reported `closed` (`B-close`). `close` sends what is queued and gives up after `closeTimeoutMs` (`B-close`). Messages still undelivered then, in flight or queued, are dropped with the report `closed`, oldest first. `close` MUST return when the queue is empty or the timeout has passed, whichever comes first (`B-close`).

### Reports

A library reports the outcome of every message to the application through a callback or event (`B-reports`). Each report names the `messageId` and a code:

| Code | Meaning |
|---|---|
| `delivered` | in a request answered 200, and not listed in `rejected[]` |
| `rejected` | refused as invalid: 400, 422, or listed in `rejected[]` |
| `failed` | refused for another reason that a retry cannot fix (401, 403, 413, other 4xx) |
| `retries_exhausted` | every attempt failed with a retryable error |
| `queue_full` | displaced from the queue |
| `too_large` | over `maxMessageBytes`, never sent |
| `invalid` | breaks a rule the library checks, never sent |
| `no_consent` | dropped because the user refused consent |
| `closed` | not sent before `close` gave up, or called after `close` |

A message handed to a way of sending that returns no answer, such as `navigator.sendBeacon` when a page goes away, is reported `delivered` with a detail that says so: it means handed over, not confirmed (`B-reports`).

A library MUST report each message exactly once (`B-reports`) and SHOULD add what it knows of the reason (status code, `rejected[]` entry, error).
