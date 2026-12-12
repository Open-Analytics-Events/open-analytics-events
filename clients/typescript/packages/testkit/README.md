# OAE testkit

This private workspace package provides a loopback HTTP endpoint for client and application tests.
It checks the test write key, request and message size limits, and the OAE ingest schemas. It
supports the six single-call routes and `/v1/batch` with JSON sent as `application/json` or
`text/plain`. A malformed batch envelope returns `400`. A valid envelope with invalid items returns
`200` with the rejected indexes. A rejected single message returns `422`.

## Use in a test

```ts
import { startTestEndpoint } from "@openanalyticsevents/testkit";

const endpoint = await startTestEndpoint({
  writeKey: "test-write-key",
  faults: [{ status: 503, headers: { "Retry-After": "0" } }],
});
try {
  // Configure the client with endpoint.url and "test-write-key", then send an event and flush.
  console.log(endpoint.requests.length); // Includes retry attempts.
  console.log(endpoint.messages); // Accepted messages in arrival order.
} finally {
  await endpoint.close();
}
```

Pages on any origin may send to it: it answers CORS preflights, which are not recorded, and exposes
`Retry-After`. Chromium lets only a page served from loopback (`localhost`, `127.0.0.1`) call it: it
blocks a page from another host. Pass `onAccept` to see each accepted message as it arrives.

Pass `{ error: "network" }` to close the connection without a response. Each fault applies to the
next request that reaches the acceptance step. Use `maxRequestBytes` and `maxMessageBytes` to
exercise size limits. Use synthetic values in tests. Request records include headers and bodies.

For command-line use, run `pnpm --filter @openanalyticsevents/testkit start` from
`clients/typescript/`. Pass `--port 0` to choose an available port. Stop it with Ctrl+C.

## Judge a running receiver

```ts
import { runReceiverTck, startSinkServer } from "@openanalyticsevents/testkit";

const sink = await startSinkServer(4100); // the receiver's http sink: binary or structured mode, to sink.url
try {
  const report = await runReceiverTck({ receiverUrl: "http://127.0.0.1:8080", sink });
  console.log(report.passed, report.results);
} finally {
  await sink.close();
}
```

The [TCK](../../../../spec/tck/README.md#receiver-cases) says how to configure the receiver. The
cases do not yet cover a whole receiver; passing them alone is not conformance.

## Run conformance checks

Run `just tck` from the repository root. The command reports each case ID with the TCK version.
Browser, Node, and Java run the same virtual-clock cases through their adapters. The live checks
also run all six calls through the HTTP endpoint (Chromium from another origin, with and without a
preflight), both normally and after an injected `503`. The
runner checks accepted `messageId` values for duplicates and compares the retry body with the
original request.
