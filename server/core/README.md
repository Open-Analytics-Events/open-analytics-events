# @openanalyticsevents/server-core

Pure OAE ingest-to-CloudEvents mapping core (no I/O).

## Exports

- **Lossless JSON:** `parseJsonLossless`, `stringifyJsonLossless`, `cloneLossless`, `toValidationView`
- **Ingest / CloudEvents mapping:** `canonicalizeIngest`, `fromIngest`, `toIngest`, and types `FromIngestOptions`, `IngestMessage`, `OaeCloudEvent`, `OaeCloudEventData`
- **Slugs and type naming:** `slug`, `typeFor`, `RESERVED_UNPLANNED_SLUG`, and types `CoreCallType`, `Result`, `TypeForInput`
- **Partitioning, time, and trace context:** `partitionKey`, `correctTime`, `isValidTraceparent`, `isValidTracestate`, `resolveTraceContext`, and type `ResolvedTraceContext`
