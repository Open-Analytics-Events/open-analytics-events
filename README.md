# Open Analytics Events (OAE)

An open format and transport for product analytics events, backed by a library ecosystem.

M1 and M2 are complete. The browser, Node, and Java clients pass TCK 1.2.0, and the TypeScript
collector and registry meet the v1 definition of done.
The [format](spec/README.md) defines the model, HTTP/JSON binding, schemas, and TCK.
The [engineering spec](docs/OAE-spec.md) describes the format and server behaviour. The
[roadmap](docs/plans/ROADMAP.md) lists the plans in order.

Operations guides: [erasure](docs/erasure.md) · [registry deployment and signature verification](docs/registry-deployment.md).

## Send a first event

Install [mise](https://mise.jdx.dev/) and [SDKMAN!](https://sdkman.io/), then run these commands from
the repository root.

```sh
mise install
sdk env install
sdk env
mise x -- just install-ts
```

Then run one example. Each starts a local test endpoint, sends one event, and prints its accepted
`messageId`. The browser example runs in Chromium and grants consent before tracking.

| Client | Command | Source |
| --- | --- | --- |
| Browser | `mise x -- just example browser` | [send.js](examples/browser/send.js) |
| Node | `mise x -- just example node` | [send.ts](examples/node/send.ts) |
| Java | `mise x -- just example java` | [SendEvent.java](examples/java/SendEvent.java) |

Run `mise x -- just tck` to see versioned conformance results for all three clients, or
`mise x -- just verify` for the full check suite. `mise x -- just --list` lists the available recipes.

`just verify` also runs the Java tests on Java 17, which the steps above do not install. Install a
17 JDK with `sdk install java <17.x>-amzn` (`sdk list java` shows the versions; do not make it the
default), or set `JAVA17_HOME` to one you have.

The model is written down once, as protobuf definitions in [spec/proto](spec/README.md): the ingest
schemas and the TypeScript and Java types are generated from them with `mise x -- just generate`, and
`just verify` fails when generated code is stale ([ADR-007](docs/adr/ADR-007-domain-model.md)).

The repository contains [spec/](spec/README.md), the [TypeScript workspace](clients/typescript/README.md),
and the [Java Maven modules](clients/java/README.md). Decisions are in [docs/adr](docs/adr/README.md).
The project is licensed under [Apache-2.0](LICENSE). For now one maintainer governs the format; there is
no shared governance yet. Nothing is published yet.

## Run the collector locally

After `mise x -- just install-ts`, start the collector with the example registry and an NDJSON sink
(under ten commands from a clean checkout, including setup). It listens on port 8080:

```sh
mkdir -p work/tmp
cat > work/tmp/quickstart-sources.yaml <<'EOF'
sinks:
  - name: file
    type: ndjson
    required: true
    options:
      path: work/tmp/quickstart-events.ndjson
sources:
  - id: web-main
    write_key_env: OAE_KEY_WEB_MAIN
    unplanned_mode: quarantine
    pii_action: hash
    keep_ip: false
EOF

OTEL_SDK_DISABLED=true OAE_REGISTRY_DIR=./registry OAE_SOURCES_FILE=work/tmp/quickstart-sources.yaml \
  OAE_PARTITION_SECRET=dev-partition-secret OAE_PII_SECRET=dev-pii-secret OAE_KEY_WEB_MAIN=wk_local \
  mise x -- node server/collector/src/cli.ts &
COLLECTOR_PID=$!

curl -fsS --retry 10 --retry-connrefused --retry-delay 1 -u wk_local: -H 'Content-Type: application/json' \
  --data '{"type":"track","userId":"u_1","event":"Order Completed","properties":{"order_id":"ord_1","revenue":42.5,"currency":"USD","item_count":2}}' \
  http://127.0.0.1:8080/v1/track

cat work/tmp/quickstart-events.ndjson
kill "$COLLECTOR_PID"
```

Segment-compatible server libraries work by pointing them at this host. The collector does not accept
compressed request bodies, so turn compression off where a library enables it (for
`@rudderstack/rudder-sdk-node`: `gzip: false`).

## Local testing endpoint

After `just install-ts`, start the private testkit from the repository root:

```sh
mise x -- pnpm --dir clients/typescript --filter @openanalyticsevents/testkit start
```

The command prints the address (`http://127.0.0.1:4319` by default), then each accepted message
as a line of JSON. Point an OAE client at that
address with the test write key `tck_write_key`, or send a request directly:

```sh
curl -fsS -u tck_write_key: -H 'Content-Type: application/json' \
  --data '{"event":"Quickstart","anonymousId":"example"}' http://127.0.0.1:4319/v1/track
```

For application tests, use `startTestEndpoint()` from the workspace package
`@openanalyticsevents/testkit`. It returns an ephemeral loopback URL, the received `requests`, the
accepted `messages`, and `close()` for test teardown. Pass `faults` to inject HTTP responses or a
network failure before accepting a request. The package [README](clients/typescript/packages/testkit/README.md)
has a complete setup example.
