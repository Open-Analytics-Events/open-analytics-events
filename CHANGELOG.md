# Changelog

One line per completed plan step, newest first. Format: `- YYYY-MM-DD — PLAN-NN step N: what changed`.

## Unreleased

## 0.4.0 — 2026-12-14

- 2026-12-14 — PLAN-22 review: importing the CLI's module no longer fails when `argv[1]` is not a file; `oae registry slug --dir` reports an unreadable plan instead of a stack trace; added a README for `@openanalyticsevents/cli`, left type declarations out of its package, and made `pack-npm` check the exact `server-core` exports.
- 2026-12-14 — PLAN-22 step 2: added `server/core` and `server/registry` to `scripts/release-version.mjs`, documented installing and running `@openanalyticsevents/cli` in `README.md` and `docs/registry-deployment.md`, and added `server/core/README.md`.
- 2026-12-14 — PLAN-22 step 1: renamed `server/registry` to `@openanalyticsevents/cli` (bin `oae`, symlink-safe entrypoint, empty published `exports`), added `tsc` build and publish metadata to `server/registry` and `server/core`, updated collector imports, and extended `scripts/pack-npm.mjs` to pack and verify both packages outside the workspace.

## 0.3.0 — 2026-12-14

- 2026-12-14 — `DuckDbSink` takes `memoryLimit(bytes)`, the most memory DuckDB uses.
- 2026-12-13 — PLAN-21 step 1: `DuckDbSink` can read and delete beside its writer: `query`, `erase` (a person, with linked anonymous ids) and `purge` (older than an instant, keeping listed ids).
- 2026-12-13 — Tooling: Oxlint (with type-aware promise rules) and Oxfmt replace ESLint and Prettier.

## 0.2.0 — 2026-12-13

- 2026-12-13 — PLAN-19 review fixes: rows are written inside a real DuckDB transaction and straight into `events` (no staging table); events being written count against the buffer limit; an event without a readable `time` is refused; retries back off; `close()` no longer hangs on a database that cannot be written and reports the lost events; tests for each flush trigger and for offline use.
- 2026-12-13 — PLAN-19 step 2: added `oae-io-duckdb` to the Java release and package checks; documented receiver wiring, queries, limits and crash-loss semantics; the packaged consumer now sends and queries a stored event.
- 2026-12-13 — PLAN-19 step 1: added the buffered `oae-io-duckdb` sink, wide `events` table, `(source, id)` deduplicating view, exact JSON storage, bounded concurrent acceptance, timed/count/close flushing and retry-on-failure tests.

## 0.1.0 — 2026-12-13

- 2026-12-13 — PLAN-18 step 4: 0.1.0 released to npm and Maven Central.
- 2026-12-13 — PLAN-18 step 4: added `just release <version>`, which checks the version and the tree, runs `just verify` and the dry run, and after confirmation tags and pushes.
- 2026-12-13 — PLAN-18 review fixes: packages carry `LICENSE` and no source maps or hidden files; the browser and Node clients report library version 0.1.0; `just release-version` (in `verify`) holds all versions together; the npm and Java consumer checks now really run and use the packages; the release workflow has a secret-free verify job as dry run and gate, publishes only from a tag, and uses current actions and Maven plugins.
- 2026-12-13 — PLAN-18 steps 2-4: added TypeScript build configs (`tsconfig.build.json`) and npm publish metadata/exports for `spec`, `model`, `core`, `browser`, `node`, `testkit` (bundling `spec/schemas` and `spec/tck` in `spec`), `just pack-npm`; unified Java version `0.1.0`, Maven Central metadata and `release` profile (sources, Javadoc, GPG, Central publishing), `just pack-java`; added `.github/workflows/release.yml`, `just release-dry-run`, and release procedure in `README.md`.
- 2026-12-13 — PLAN-20 review fixes: the Java receiver hashes an unpaired surrogate as the collector does (U+FFFD, for `pii_action` and the partition key); shared fixtures also cover a batch with shared context, `context.traits` that is not an object, and non-ASCII and non-string identifiers; the log test now requires the failing sink to be reached.
- 2026-12-13 — PLAN-20 step 1: added `x-oae-consent` gating and `x-oae-pii` / identifier-trait handling (`HASH` default, `DROP`, `ALLOW`) to `server/java/oae-receiver` (including quarantined events, per-category consent-drop counters, and build-time `piiSecret` enforcement), shared parity fixtures in `server/fixtures/privacy/` verified by both receivers, and updated `README.md`.
- 2026-12-13 — PLAN-18 step 1: `spec/` is versioned; a checkout without `docs/` verifies (plan and spec-copy checks are skipped there, public links into `docs/` removed). Added `just secrets-check` and `secrets-push` for the release secrets.
- 2026-12-12 — PLAN-15 review fixes: the loader applies the same `registry.lock` check as lint, to every locked file and published version, not only the versions it validates with; the reload test covers a schema that does not compile again; the quickstart works from a clean checkout and no longer uses the OTLP port; corrected the erasure and registry deployment pages.
- 2026-12-12 — PLAN-15 step 3: added collector quickstart to `README.md`, wrote `docs/erasure.md` and `docs/registry-deployment.md` (linked from `README.md`), recorded deferred extras and choices in `docs/OPEN_QUESTIONS.md`, ticked the v1 definition of done in `docs/OAE-spec.md`/`docs/SPEC.md`, and verified `just verify` on a clean copy.
- 2026-12-12 — PLAN-15 step 2: added `oae registry diff <a> <b>` (`patch`, `minor`, `major`, `none`) and enforced `registry.lock` verification at load and SIGHUP reload (published schemas must match `registry.lock`; drafts load without a lock entry; failed reload keeps previous registry serving).
- 2026-12-12 — PLAN-15 step 1: added C17 compatibility integration tests in `server/collector/test/compat.test.ts` verifying unmodified `@segment/analytics-node` and `@rudderstack/rudder-sdk-node` clients sending `identify` and `track` to the collector.
- 2026-12-12 — Owner decision: the name stays Open Analytics Events; the README says one maintainer governs the format.

- 2026-12-12 — Owner decision: identifier traits in `context.traits` follow the source's `pii_action` on every call.

- 2026-12-12 — PLAN-14 review: a rejected event gets the consent and PII rules of every usable major; `properties` or `traits` that are not objects are removed; lint rejects a `direct` annotation below the top level; spans carry only known routes and methods; unplanned events are counted as `unplanned`; optional-sink publish spans belong to their own request; hashing without `OAE_PII_SECRET` is refused at start and reload; `@opentelemetry/sdk-metrics` is a runtime dependency; `just verify` passes.

- 2026-12-12 — PLAN-14 step 2: added OTLP collector telemetry with SERVER/PRODUCER spans, W3C parentage and event links, CloudEvents/OAE attributes without identifiers, all specified counters and sink-duration histograms, and in-memory exporter C12/metrics coverage; `just verify` passes.

- 2026-12-12 — PLAN-14 step 1: added Stage 8 consent and PII processing for annotated properties and standard identifier traits, privacy metadata in compiled registry results, safe direct-property linting, and privacy-processed rejected-event DLQ routing for single and batch calls; C14 and all 64 collector/registry tests pass.

- 2026-12-12 — Agent rule: code comments and test names do not refer to plans; removed the existing references.

- 2026-12-12 — `EventSink` states that a sink must tolerate a repeated event (a retry after 503). The Java receiver's missing privacy controls are a roadmap follow-up.

- 2026-12-12 — Java receiver: generated message ids come from `uuid-creator` 6.1.1, as in the Java client, replacing the receiver's own UUIDv7 class. `just verify` green (`work/tmp/logs/uuid7-java-verify.log`).

- 2026-12-12 — Collector: a message sent without a `messageId` now gets a UUIDv7 (`CE-id`) instead of a UUIDv4; adds `uuid` 14. `just verify` green (`work/tmp/logs/uuid7-verify.log`).

- 2026-12-12 — PLAN-17 review: fixed what the tests missed. Without a partition secret every message was rejected as `schema_violation` (now refused at build, as are duplicate or empty write keys); responses had no CORS headers, so browsers could not read them; `traceparent` was not validated and the request header applied to batch items; a batch item that was not an object answered 500; trailing content after the JSON was accepted; generated ids were UUIDv4, not v7; dead-lettered events had no `dlqreason`; a sink that threw answered 500 and the timeout completed the sink's own future; a date-only `sunset` moved by a day west of UTC; schema references were not compiled at load; 405 lacked `Allow`; `Source.toString()` printed the write key. Libraries are now the latest stable (networknt 3, Jackson 3, SnakeYAML 2.7); `Registry.load(Path)` replaces the overloads that took an `ObjectMapper`. The TCK test now checks `timeChecks`. `just verify` green (`work/tmp/logs/PLAN-17-review-verify.log`).

- 2026-12-12 — PLAN-17 step 2: added the minimal Java registry, exact-JSON CloudEvents mapping, asynchronous sinks with timeout and dead-letter routing, receiver TCK and HTTP-host coverage, dependency-boundary checks, ADR-004 amendment, and Justfile integration.

- 2026-12-12 — PLAN-17 step 1: added the separate Java receiver build, asynchronous request/response contract, bundled ingest-schema validation, authentication, origin and size checks, and all message TCK verdicts.

- 2026-12-12 — TCK 1.3.1 (owner): the five non-`track` receiver cases expected `dataschema` under `events/core/`; corrected to `core/`, where the registry publishes core schemas. The collector now passes all 7 receiver cases with its `http` sink in binary and structured mode, and its test requires all of them. `just verify` green.
- 2026-12-12 — PLAN-13 review: fixed what the tests missed. The `http` sink had no timeout (a silent sink held requests open; now 5 s per request, `timeout_ms`); a hanging optional sink blocked the others (now one queue per sink); a reload closed sinks still in use and shutdown could skip their queued events; a lone surrogate in `messageId` made binary delivery answer 503; the dedup store scanned every entry once full; bad numeric settings disabled limits and `OAE_DEDUP_STORE` was ignored; a second `SIGHUP` during a reload was lost. C15 did not test a broken sources file (duplicate log lines satisfied its wait). `just verify` green (`work/tmp/logs/PLAN-13-review-verify.log`).
- 2026-12-12 — PLAN-13 step 3: added dynamic `reload()` (swapping registry, sources, and sinks while draining/closing replaced sinks), `buildSinksFromConfig`, and `src/cli.ts` handling `SIGHUP` reload (keeping previous config on broken schema or sources) and `SIGTERM` graceful drain (C15, C16); `just verify` green.
- 2026-12-12 — PLAN-13 step 2: added Stage 9 `(source, id)` deduplication with `MemoryDedupStore` (`OAE_DEDUP_TTL` duration parsing, TTL expiry, bounded eviction), recording keys only after all required sinks accept, and C7 tests (`test/dedup.test.ts`).
- 2026-12-12 — PLAN-13 step 1: added exponential-backoff retries (3 retries, base 100 ms with jitter), bounded background `OptionalSinkQueue` (drops & counts when full, drains on close), required dead-letter publishing for quarantined events (503 on failure), CloudEvents HTTP binary (default) and structured content modes in `createHttpSink`, and binary-mode decoding in `startSinkServer` (testkit + TCK config/README).
- 2026-12-11 — PLAN-16 review: re-checked the code against the plan (no changes needed); existing test assertions are unchanged, `rg -i fastify server` is empty, a real-socket smoke run gave the expected 404, 405 + `Allow`, bodyless `HEAD` and 401, and `just verify` passes (`work/tmp/logs/PLAN-16-review-verify.log`).

- 2026-12-11 — PLAN-16 step 4: closed out PLAN-16 (`just plans-index`, `just plans-check`, `just verify` green, `work/.agent-context.md` updated).

- 2026-12-11 — PLAN-16 step 3: switched `createCollectorApp` in `server/collector/src/app.ts` to the `node:http` adapter, removed `fastify` from `server/collector/package.json`, added `test/import-rule.test.ts` enforcing the HTTP import boundary (red-run verified), verified TS and Java example delivery, and passed `just verify`.

- 2026-12-11 — PLAN-16 step 2: added `src/adapters/node-http.ts` (`node:http` adapter with `Content-Length` and streaming body caps, 10 s / 30 s / 65 s default timeouts with option overrides, peer address forwarding, and graceful `close()`) and real-socket tests in `test/node-http-adapter.test.ts`.

- 2026-12-11 — PLAN-16 step 1: added `src/contract.ts`, `src/logger.ts` (pino with redaction and query-string stripping), and `src/handler.ts` (routes, CORS, 404/405/HEAD, stages 1–7 & 10) with no Fastify types; thinned `src/app.ts` to a Fastify adapter calling `handle`; ported collector tests to `send(app, request)` and added direct handler tests.

- 2026-12-11 — PLAN-12 step 3: implemented stage 10 (`stage10-publish.ts`), `ndjson` and `http` (structured mode) sinks, dead-letter routing for `quarantine` (and startup warning + drop counter when no DLQ sink is configured), 503 + `Retry-After` on required sink failure, verified `track` receiver TCK cases, TS and Java example delivery to the collector, and `just verify`.

- 2026-12-11 — PLAN-12 step 2: implemented stages 4–7 (`stage4-shape.ts`, `stage5-normalize.ts`, `stage6-resolve.ts`, `stage7-schema.ts`), `unplanned_mode` handling, RFC 9457 problem+json and batch `rejected[]` responses, extended `@openanalyticsevents/testkit` receiver runner with `runReceiverMessageCases`, and verified C6, C10 (validation), and all 52 message TCK cases.

- 2026-12-11 — PLAN-12 step 1: created `server/collector` (`@openanalyticsevents/server-collector`) with Fastify app factory, `/healthz`, cached `/readyz` checking registry + required sinks, `sources.yaml` parser (with top-level `sinks:` and per-source subsets), stages 1–3 (body size limits, `application/json` & `text/plain` lossless JSON, constant-time Basic + body `writeKey` auth, `Origin` & CORS preflight exposing `Retry-After`), log redaction, and C8/C9/readiness/log-redaction tests.

- 2026-12-11 — PLAN-11 step 2: implemented `server/registry` (`@openanalyticsevents/server-registry`) with `plan.yaml` parser, Ajv 2020 strict-mode loader/compiler, lint rules 1–5 & 7 (and rule 6 warning), `registry.lock` manager, `oae registry lint|lock|slug` CLI, example `registry/` (`Order Completed` v1.0.0 deprecated + v2.0.0 active + `registry.lock`), and C13 tests; wired `registry-lint` into `just verify` (green).

- 2026-12-11 — PLAN-11 step 1: described CloudEvents `data` payloads (`DataContext`, `IdentifyData`, `TrackData`, `PageData`, `ScreenData`, `GroupData`, `AliasData`) in `spec/proto/oae/v1/data.proto`, extended `modelgen` to generate `registry/core/<call>/1.0.0.schema.json` and check them in `just generate-check`, and added 61 core-schema validation tests.

- 2026-12-11 — PLAN-10 review: fixed `toIngest` reading a track event named after a call ("Page") as that call, `__proto__` keys and an empty `context` being lost from `data`, a body `tracestate` joining a header `traceparent`, and a `time` before year 0000; the receiver cases are now checked against the core; `just verify` passes.
- 2026-12-11 — PLAN-10 review: a client-sent `originalTimestamp` is dropped (owner; `CE-data`, `CE-round-trip`).
- 2026-12-11 — PLAN-10 step 2: implemented `fromIngest`, `toIngest`, `canonicalizeIngest`, lossless JSON number handling (`JSON.rawJSON`), time correction, HMAC `partitionKey`, and W3C Trace Context hoisting in `server/core`; added C1, C2 (1000 runs), C4, C5, and >2^53 lossless number tests plus receiver TCK cases for `identify`, `page`, `screen`, `group`, and `alias`; `just verify` passes.

- 2026-12-11 — PLAN-10 step 1: added `server/core` (`@openanalyticsevents/server-core`) to the pnpm workspace and implemented `slug()` and `typeFor()` with C3 table and property tests (`slug(slug(x)) = slug(x)`).

- 2026-12-11 — PLAN-09 review: the receiver runner compares numbers exactly (new case `receiver-track-exact-numbers`, which now carries `CE-numbers`), requires structured mode at its sink, reports an unreachable or silent receiver as failed cases, and does not pass an empty run; every expected event has a checked time; the test registry's `plan.yaml` follows the spec's shape.
- 2026-12-11 — PLAN-09 step 3: added black-box HTTP receiver TCK runner and HTTP sink server to `@openanalyticsevents/testkit`, tested against a fake receiver (including attribute mutation and time-offset failure checks), updated `spec/tck/README.md` and bumped `spec/tck/tck.json` to `1.3.0`; `just verify` passes.
- 2026-12-11 — PLAN-09 step 2: added receiver TCK case schema, CloudEvents 1.0 JSON schema, test configuration and registry, and `receiver-track-order-completed` case under `spec/tck/receiver/`; updated `gaps.json` and spec tests.
- 2026-12-11 — PLAN-09 step 1: added normative `spec/mappings/cloudevents.md` with `CE-*` rule ids (including exact numeric pass-through), linked it from `spec/README.md`, wired `CE-*` rule coverage into the spec TCK tests, and recorded initial gaps in `spec/tck/gaps.json`.
- 2026-12-11 — PLAN-08 step 5: closed gaps found in review: every constraint with its value is listed in `clients/model-constraints.txt` and compared by both languages; the libraries may not limit a string the model leaves free; the Java counterpart test rejects outdated exceptions; ADR index says `Accepted`.
- 2026-12-11 — PLAN-08 step 4: documented the drift guarantee in `docs/adr/ADR-007-domain-model.md`, set ADR-007 to `Accepted`, and verified `just verify` passes.
- 2026-12-11 — PLAN-08 step 3: added descriptor-driven rule drift tests (`rules-drift.test.ts` and `RulesDriftTest.java`) that test every Protovalidate constraint at its boundary values against `isSendable` or require an explicit receiver-only entry; verified on red-run copies changing `Track.event` max_len to 100 and adding `max_len = 50` to `Page.name`.
- 2026-12-11 — PLAN-08 step 2: TypeScript and Java counterpart tests now check every field's type (scalars, nested messages, maps, repeated, deliberate value-object/open-object exceptions) and requiredness against the generated protobuf descriptors; verified on a red-run copy changing `UserTraits.age` to `string`.
- 2026-12-11 — PLAN-08 step 1: TypeScript and Java counterpart tests now check fields in both directions (proto -> domain and domain -> proto), with explicit exception lists for non-field helpers and `CommonFields.type`; verified on a red-run copy removing `Address.street`.

- 2026-12-11 — PLAN-07 review: `just generate-check` no longer overwrites the committed schemas before comparing them, so a hand edit now fails it; Java typed setters work on immutable maps and leave the application's maps unchanged, `Calls.of` fills the typed fields, empty `properties` are sent, `Rules.isSendable(Call)` judges a call as its message is judged, and a call prints no values; TypeScript checks all four open objects on every call again, `alias` may leave `userId` to the library, and `sentAt` and `writeKey` are not call fields; the generated schemas accept and reject what the hand-written ones did (296 272 comparisons). PLAN-07 closed on the owner's instruction.

- 2026-12-11 — PLAN-07 step 6: the Java quickstart uses the typed `Track`; READMEs for the Java modules, the TypeScript packages (`model`, `proto`, `modelgen`) and the repository name the generated model and `just generate`; `just verify` passes. Steps 1 and 2 keep their manual owner reviews open, and the step-2 round-trip item is recorded as not met (see `docs/OPEN_QUESTIONS.md`).
- 2026-12-11 — PLAN-07 step 5: `oae-model`, the Java domain layer (sealed `Call` with `Identify`, `Track`, `Page`, `Screen`, `Group`, `Alias` as fluent typed calls, value objects, `Identity`, `Context`, typed traits, `Rules`, `Message`); `Client` takes the typed calls (`identify(Identify)`, …, `call(Call)`) and the `Map` methods are gone; the core's own `CallType` is replaced by the model's; a test checks every field of the generated types against the domain classes.
- 2026-12-11 — PLAN-07 step 4: `@openanalyticsevents/model`, the TypeScript domain layer (six calls, identity, value objects, open objects, standard traits, `isSendable`), with a test that compiles a check per field of the generated types; `core` takes its call types and its `B-invalid-call` checks from it, so `node` and `browser` use it too.
- 2026-12-11 — PLAN-07 step 3: `.proto` definitions of all six calls, the batch, the context and the standard traits; all nine ingest schemas are now generated (`just generate`), the hand-written ones replaced; a test checks the traits of `spec/traits.md` against the definitions.
- 2026-12-11 — PLAN-07 step 2: protobuf definitions of `track`, `context` and the common fields under `spec/proto/` (Buf, Protovalidate, own options for rule ids); `just generate` and `just generate-check` write the JSON Schemas (new generator in `packages/modelgen`), the TypeScript types (`@openanalyticsevents/proto`, protobuf-es) and the Java types (`oae-proto`, protoc 37 through mise); the generated `track`, `common` and `context` schemas replace the hand-written ones; a test proves the same accept/reject results and rule ids on every TCK case.
- 2026-12-11 — PLAN-07 step 1: ADR-007 (protobuf is the source of the model), a concept table in `spec/model.md` and `spec/traits.md` (standard user and group traits with types and privacy classes); a test maps every schema field to a concept.
- 2026-12-11 — PLAN-05 review fixes: the testkit allows cross-origin pages and its command prints accepted messages; the quickstarts import the packages by name and are type-checked, linted and run by `just verify`; the README names the Java 17 requirement.

- 2026-12-11 — PLAN-05 complete: M1 format and clients meet the conformance and delivery checks. `just verify` passes.

- 2026-12-11 — PLAN-05 step 3: document and verify one-event browser, Node, and Java quickstarts from a source-only copy.

- 2026-12-11 — PLAN-05 step 2: add `just tck` to `just verify`. All adapters pass TCK 1.2.0, and live Chromium, Node and Java each deliver six calls once with and without a retry.

- 2026-12-11 — PLAN-05 step 1: add a private testkit for local HTTP ingestion, with auth, limits, schema checking, request recording and scripted faults.

- 2026-12-11 — PLAN-04 complete: `just verify` passes; the Java client implements and tests all four plan steps.

- 2026-12-11 — PLAN-04 review (owner): Java `sessionId` takes a supplier read at each call, replacing the fixed string, and a `traceparent` supplier is added.

- 2026-12-11 — PLAN-04 review (owner): `OaeClient.builder` sets `auth`, `contentType`, `requestTimeout`, `codec` and the delivery options; it replaces the three- and four-argument constructors.

- 2026-12-11 — PLAN-04 review: fixed reports lost and a stack overflow when an answer is immediate or a report callback makes a call; reports are now made without the queue lock; a call no longer throws for an unreadable or endlessly nested map; `null` fields count as absent and arrays, strings and times are copied at the call; the receiver address keeps its path prefix and must be http(s); a stalled answer body times out; impossible options are refused. `just java-17` runs the tests on a 17 runtime and is part of `just verify`.

- 2026-12-11 — PLAN-04 step 4: test-scoped Java TCK adapter following the five-part contract; all client cases run through it and a direct sample case verifies its report.

- 2026-12-11 — PLAN-04 step 3: default `OaeClient` using Jackson 3 and `java.net.http`, Basic auth, request timeouts and no redirects; local-server end-to-end and 503 `Retry-After` tests; README documents custom `JsonCodec` implementations.

- 2026-12-11 — PLAN-04 step 2: bounded Java delivery queue, batching and request-size splitting, one request in flight, stable retries with jitter/`Retry-After`, reports, `flush()` and timed `AutoCloseable`; all 28 TCK client cases and a concurrent-producer test pass.

- 2026-12-11 — PLAN-04 step 1: Java 17 message builders for the six calls, injected clock/id sources, UUIDv7, validation and size support; public `JsonCodec` with Jackson 3.3.0 isolated in `oae-client`; TCK message cases pass.

- 2026-12-11 — PLAN-03 review (owner): the browser client holds calls until `setConsent`; new binding rule `B-consent` and report code `no_consent`; `setPersistence` removed.
- 2026-12-11 — PLAN-03 review (owner): `clients/ts` renamed to `clients/typescript`; the browser client strips query strings and fragments from the page address and referrer unless `keepQueryString`.
- 2026-12-11 — PLAN-03 complete: `just verify` passes.
- 2026-12-11 — PLAN-03 step 5: TCK adapters for the Node and browser clients; every client case passes through each.
- 2026-12-11 — PLAN-03 step 4: `@openanalyticsevents/browser`: visitor and session ids in memory until storage is allowed, `identify` and `reset`, page context, and `sendBeacon` when the page goes away (Chromium test); `B-reports` says what `delivered` means for a beacon. Adds Playwright 1.65.2.
- 2026-12-11 — PLAN-03 step 3: `@openanalyticsevents/node`: HTTP/JSON over `fetch` with Basic auth, no default `anonymousId`, queued messages sent when the process runs out of work.
- 2026-12-11 — PLAN-03 step 2: delivery queue, `Transport` interface and its HTTP/JSON implementation in `@openanalyticsevents/core`; all TCK client cases pass.
- 2026-12-11 — PLAN-03 step 1: the six calls in `@openanalyticsevents/core`, checked against the TCK message cases and ingest schemas; npm scope renamed from `@oae` to `@openanalyticsevents` (owner); adds `uuid` 14.0.3.
- 2026-12-11 — Naming (owner): Java group id `io.openanalyticsevents`, base package `io.openanalyticsevents.client`.
- 2026-12-11 — PLAN-02 follow-up (owner): server libraries have no default `anonymousId`; new rule `B-invalid-call` and report code `invalid`; calls after `close` are reported `closed`; two new client cases, TCK 1.1.0.
- 2026-12-10 — PLAN-02 review: requests are split to stay within `maxRequestBytes`; message size is counted in UTF-8 bytes; `close` reports queued messages as `closed` too; `Retry-After` wording made exact; empty `name` and `category` accepted; the TCK adapter contract made implementable (epoch clock, timers, field objects, default ids in `tck.json`); three new client cases (26 in total); OpenTelemetry names and statuses checked against the registry (`url.referrer` and `locale.id` do not exist); the model no longer names transport details; added the two document tests the step entries describe but that were missing, and the validator helper no longer ignores unannotated failures.
- 2026-12-10 — PLAN-01 review: `core` sources no longer see Node types (separate test tsconfig); `plans-check` rejects ticked steps with open checks, duplicate names, malformed step headings and step-less complete plans; `links-check` covers `clients/` and `spec/` and skips code and build output; `.env` files ignored; fixed the mise link and the registry URL in `OPEN_QUESTIONS.md`.
- 2026-12-10 — PLAN-02 complete: `just verify` passes; every check of its four steps ran and a deliberately wrong case, schema and rule each fail a test.
- 2026-12-10 — PLAN-02 step 4: the TCK in `spec/tck/`: `tck.json` (TCK 1.0.0 for format 1.0), `message-case.schema.json`, `client/case.schema.json`, 23 client cases (batching, flush, queue, auth, content type, retries with `Retry-After` and backoff, non-retryable answers, `rejected[]`, one request in flight, size limit, close, ids, context and integrations pass-through), `gaps.json` (rules with no case and why) and `README.md` (case formats, the adapter contract, how the kit changes). Tests: the cases follow their schemas, every expected request is a valid batch built from the case's ids, every rule of the model and the binding has a case or a gap, and a small reference client (`packages/spec/test/reference-client.ts`) reproduces every client case's requests and reports.
- 2026-12-10 — PLAN-02 step 3: `spec/mappings/opentelemetry.md` (non-binding): each call as an OpenTelemetry log record with an event name, a target or a stated gap for every model field, privacy and trace-correlation notes; a test fails when a model field has no entry.
- 2026-12-10 — PLAN-02 step 2: ingest schemas in `spec/schemas/ingest/` (JSON Schema 2020-12: context, common definitions, the six calls, batch; every constraint annotated with its rule id), 52 TCK message cases in `spec/tck/messages/`, and the private `@oae/spec` test package in `clients/ts/packages/spec` (Ajv 2020 strict + `ajv-formats`) that runs every case against the schemas, checks annotations and rule ids, that `model.md` names no encoding or transport, and that `docs/SPEC.md` equals `docs/OAE-spec.md`.
- 2026-12-10 — PLAN-02 step 1: `spec/README.md`, `spec/model.md` (rule ids `M-…`: calls, fields, identity, context, privacy, format version `context.oae.specVersion`), `spec/bindings/http-json.md` (rule ids `B-…`: endpoints, authentication, content types, responses, client delivery defaults, retries, backoff, closing, reports) and `docs/SPEC.md`, a copy of the engineering spec.
- 2026-12-10 — PLAN-01 complete: `just verify` passes and fails on a deliberately failing test in either language.
- 2026-12-10 — PLAN-01 step 4: TypeScript workspace in `clients/ts` (strict `tsconfig.base.json`, ESLint, Prettier, Vitest, placeholder `@oae/core`), Maven parent and wrapper in `clients/java` (`--release 17`, JUnit, Spotless with google-java-format, placeholder `oae-client-core`), and `just verify` running scripts, plans, links, formatting, TypeScript and Java.
- 2026-12-10 — PLAN-01 step 3: `docs/adr/` (template, index, ADR-001 to ADR-006), `docs/OPEN_QUESTIONS.md` seeded from the spec, and `just links-check` (`scripts/links-check.mjs` with tests).
- 2026-12-10 — PLAN-01 step 2: `scripts/plans-index.mjs` with tests, `just plans-index`, `plans-check`, `plans-open` and `test-scripts`; skills `new-plan` and `implement-plan`; `AGENTS.md` aligned with the tooling.
- 2026-12-10 — PLAN-01 step 1: project root with `mise.toml` (Node LTS, pnpm, just; `TMPDIR` in `work/tmp/sys`), `.sdkmanrc` (JDK 25), `Justfile`, `.gitignore`, Apache-2.0 `LICENSE` and a `README.md` stub.
- 2026-12-11: PLAN-11 review: `validateTrack` resolves track events only; `plan.yaml` rejects impossible `sunset` dates and duplicate versions; lint warns (rule 4) on a published schema missing from `registry.lock`.
- 2026-12-11: PLAN-11 review decisions (owner): a published schema missing from `registry.lock` is a rule 4 error; a change of `x-oae-pii` requires a MAJOR bump (spec rule 5 updated); retired top version falls back, unchanged.
