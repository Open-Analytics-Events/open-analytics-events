# OAE Technology Compatibility Kit (TCK)

The TCK judges any OAE library or receiver by the same cases. It is versioned with the format in [tck.json](tck.json): a library is *conformant with TCK 1.3.1* when it passes every client case, and a receiver is *conformant* when it passes the message cases and the `core` receiver cases.

| Part | Files | Who is judged |
|---|---|---|
| Message cases | [messages/](messages/) | A receiver's validation, and (through the adapter) the messages a library produces |
| Client cases | [client/cases/](client/cases/) | A library's delivery behaviour: batching, retries, reports |
| Receiver cases | [receiver/cases/](receiver/cases/) | Any running receiver over HTTP (ingest, mapping, sinks) |
| Gaps | [gaps.json](gaps.json) | Rules that deliberately have no case, with the reason |

Every case has a stable `id` equal to its file name, and lists the `rules` it exercises, by the ids of the [model](../model.md), the [HTTP/JSON binding](../bindings/http-json.md) and the [CloudEvents mapping](../mappings/cloudevents.md). A repository test fails when a MUST rule has neither a case nor an entry in `gaps.json`.

## Message cases

One JSON object per file, described by [message-case.schema.json](message-case.schema.json):

| Key | Meaning |
|---|---|
| `id`, `title` | Stable id and a sentence |
| `schema` | Which [ingest schema](../schemas/ingest/) the message is checked with: a call, or `batch` |
| `message` | The message, or the batch body |
| `valid` | `true`: the schema MUST accept it; `false`: the schema MUST reject it |
| `reason` | Of an invalid case: the `rule` and the JSON `pointer` of the field that must fail |
| `sender` | `oae-library` for what an OAE library sends: then `messageId` and `context.oae.specVersion` are required as well |
| `rules` | The rules the case exercises |

A runner reports each case by id: *passed* when the result matches `valid`, and for an invalid case when the rejection names `reason.rule` at `reason.pointer` (or a rule annotated together with it).

## Client cases

One JSON object per file, described by [client/case.schema.json](client/case.schema.json). A case drives a library through an adapter on a virtual clock and compares what the library did with what the binding requires.

| Key | Meaning |
|---|---|
| `id`, `title`, `rules` | As above |
| `start` | The virtual clock's first value (RFC 3339); every `atMs` is relative to it |
| `ids` | The ids the library's id source returns, in order: the first call gets `ids[0]`, the next `ids[1]` |
| `random` | The values the jitter source returns, in order; the last repeats. Default `[0.5]` |
| `config` | The library's options; a key that is absent has the binding's default |
| `steps` | What happens, in order |
| `expect` | The requests the library MUST have sent and the reports it MUST have made |

### Config

| Key | Default | Binding |
|---|---|---|
| `writeKey`, `auth` (`basic` or `body`), `contentType` | `"tck_write_key"`, `basic`, `application/json` | B-auth, B-content-types |
| `anonymousId`, `sessionId` | `defaults` in [tck.json](tck.json) | M-library-anonymous-id, M-session-id |
| `maxRequestBytes` | 512000 | B-limits |
| `maxBatchSize`, `flushIntervalMs`, `maxQueueSize`, `maxMessageBytes` | 20, 5000, 1000, 32768 | B-batching, B-queue, B-limits |
| `maxRetries`, `retryBaseDelayMs`, `retryMaxDelayMs`, `closeTimeoutMs` | 5, 1000, 30000, 10000 | B-retry, B-backoff, B-close |

### Steps

| Step | Meaning |
|---|---|
| `{"track": {…}}` (also `identify`, `page`, `screen`, `group`, `alias`) | The application makes a call. The object holds the call's fields as the model defines them, without `type` and `messageId` |
| `{"advanceMs": n}` | Time passes: every timer due within *n* milliseconds fires, in order, and the library settles after each |
| `{"respond": {"status": 500}}` | The receiver answers the oldest request that has no answer. `headers`, `contentType` and `body` as sent; `{"respond": {"error": "network"}}` fails the transport instead |
| `{"flush": true}` | The application calls `flush()`, which resolves when everything queued is sent and answered |
| `{"close": true}` | The application calls `close()`; time advances until it resolves, which the library MUST make happen by `closeTimeoutMs` |

A `respond` step MUST have a request waiting for it; a case that responds earlier is a wrong case, not a wrong library.

### Expectations

`expect.requests` lists every request in the order sent: `atMs` (when the adapter's transport received it), `method`, `path`, `auth`, `contentType` and the JSON `body`. `expect.reports` lists every report in the order made: `atMs`, `code` and `messageId`.

How a runner compares:

- `auth` is `basic` when the request has `Authorization: Basic base64(writeKey + ":")` and no `writeKey` in the body, and `body` when it has the body field and no `Authorization` header; anything else fails the case. `contentType` is the `Content-Type` header.
- Requests: exact, field by field, for everything except `context`, where the expected keys MUST be present and equal and the library MAY add keys of its own (the library's name and version, the page it observes). No request outside the list is allowed, so a library MUST NOT send more often than the binding says.
- For an adapter that remembers the user from `identify`, `expect.browserUserIds` adds an exact `userId` expectation to the request messages with those `messageId` values. The shared `expect.requests` applies to adapters without remembered identity.
- Reports: exact. Each message is reported exactly once, with the code the binding defines: `delivered`, `rejected`, `failed`, `retries_exhausted`, `queue_full`, `too_large`, `invalid`, `closed`.
- A case ends after its last step; anything the library still has pending is a failure of the case.

## Receiver cases

One JSON object per file under [receiver/cases/](receiver/cases/), described by [receiver/case.schema.json](receiver/case.schema.json). A receiver under test starts with the documented test configuration in [receiver/config.json](receiver/config.json) (source `web-main`, write key `tck_write_key`, partition secret `test-secret`, and the test registry under `receiver/registry/`) and sends events to the runner's `http` sink.

To run them:

1. Configure the receiver from `config.json`: the source and write key, the partition secret, the registry, `unplannedMode`, IP retention off (`keepIp`), and one required `http` sink in **binary** or **structured** content mode.
2. Choose a port for the sink, point the receiver's sink at `http://127.0.0.1:{port}/events`, and start the receiver on the same machine (the sink listens on loopback, and `receivedAt` is compared with the runner's clock).
3. Call the testkit: `runReceiverTck({ receiverUrl, sink: await startSinkServer(port) })`. A receiver publishes to the sink before it answers.

| Key | Meaning |
|---|---|
| `id`, `title`, `rules` | Stable id (`receiver-…`), a sentence, and the rules exercised |
| `profile` | `core` (required for conformance) or an optional profile (`privacy`, `telemetry`) |
| `request` | The HTTP `method`, `path`, `auth` (`basic`, `body`, `none`), `headers` and `body` |
| `expect` | Expected HTTP `status`, optional `body`, expected CloudEvents `events` (validated against [receiver/cloudevent.schema.json](receiver/cloudevent.schema.json)), and `timeChecks` |

The runner judges the receiver as a black box over HTTP alone, with no fixed clock: non-clock attributes and `data` fields are compared exactly, while `time` and `data.receivedAt` are checked by their format (RFC 3339 UTC, millisecond precision), request window, and relation (`receivedAt - time`). Numbers are compared by their exact value, also beyond the precision of a double, so a case file must be read the same way. Every expected event has one time check.

## The adapter contract

A runner drives a library through an adapter that the library's authors write, in the library's own language. The contract has five parts.

```text
createClient(config, sources, transport, onReport) -> client
sources   = { clock(): ms since the Unix epoch,  ids(): next value of `ids`,  random(): next value of `random`,
              schedule(delayMs, task) -> cancel() }
transport = { send(request): Promise<response> }      // request = { method, path, headers, body (string) }
response  = { status, headers, body } | { error }
client    = { identify(fields), track(fields), page(fields), screen(fields), group(fields), alias(fields),
              flush(), close() }          // fields = the object of the call step
onReport  = ({ code, messageId, detail? }) => void
```

1. **Sources replace the environment.** The clock, the id source and the jitter source are the case's, so runs are repeatable. The library MUST take every time reading, timer, generated id and random number from them. The clock starts at the case's `start`; `advanceMs` moves it and runs the scheduled tasks that fall due.
2. **The transport is the runner's.** It records each request with the time the library called `send`, and returns a promise that the runner resolves with the next `respond` step. The adapter MUST NOT retry or buffer on its own: that is what the case judges.
3. **A call step maps to one client method.** The adapter builds the call from the step's fields: they go into the message as they are. The library adds `type`, `messageId`, `timestamp`, `sentAt`, the stored `anonymousId`, `context.sessionId` and `context.oae.specVersion` as the model and the binding say.
4. **Reports go to `onReport`**, with the code and the `messageId` the library gave the message.
5. **The adapter sets nothing the case does not say.** A server-side library has no `anonymousId` of its own, so its adapter configures the case's `config.anonymousId` (or the default). Where the library adds context of its own (its name and version, the page), the adapter configures it to a fixed value, so that two runs agree.

Run `just tck` from the repository root to exercise the in-repository adapters and see the version and result for each case. The [testkit](../../clients/typescript/packages/testkit/README.md) provides the checking endpoint.

## The reference client

The repository carries a small reference implementation of the binding's client rules ([`clients/typescript/packages/spec/test/reference-client.ts`](../../clients/typescript/packages/spec/test/reference-client.ts)), written only to run the cases. A test drives it with every client case and compares the result with `expect`: so the cases are known to be consistent with the binding before any real library meets them. The reference client is not a library and is not published; where it and the binding's text disagree, the text wins and the reference client is wrong.

## Changing the kit

- A new MUST rule needs a case or a gap; the test `every MUST rule has a case or a stated gap` fails otherwise.
- A case's id never changes meaning. To change what a case proves, add a case with a new id and retire the old one in the same change to the kit's version.
- A breaking change to the cases bumps `tckVersion`'s major; a new case bumps the minor; an edit that proves the same thing bumps the patch.
