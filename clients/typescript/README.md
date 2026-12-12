# TypeScript clients

A pnpm workspace. `just` recipes at the repository root run everything; from this directory:

```sh
pnpm install
pnpm verify   # eslint, tsc, vitest, prettier --check
pnpm format   # prettier --write
```

Packages live in `packages/*` and are private until publishing is decided. The page tests need Chromium
(`just install-ts` downloads it).

| Package                                                  | What it is                                                                                                                                                |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@openanalyticsevents/model`](packages/model/README.md) | The domain layer of the model: the six calls as types, identity, the value objects, the context and the traits. No delivery, no HTTP, no protobuf runtime |
| `@openanalyticsevents/proto`                             | The model as generated TypeScript (protobuf-es), from `spec/proto`. Committed, never edited by hand                                                       |
| `@openanalyticsevents/modelgen`                          | The generators: Buf, protobuf-es, protoc and the JSON Schema plugin (`just generate`)                                                                     |
| `@openanalyticsevents/core`                              | The queue, retries, the `Transport` interface and its HTTP/JSON implementation over the model's calls                                                     |
| `@openanalyticsevents/node`                              | The client for Node                                                                                                                                       |
| `@openanalyticsevents/browser`                           | The client for web pages                                                                                                                                  |
| `@openanalyticsevents/spec`                              | Tests of the format documents under `spec/`                                                                                                               |
| `@openanalyticsevents/testkit`                           | The local checking endpoint and the TCK runner                                                                                                            |

## Using a client

Calls take one object with the field names of the [format](../../spec/model.md); their types are those of [`@openanalyticsevents/model`](packages/model/README.md), which `core` re-exports (`TrackFields`, `GroupFields`, …). They never throw:
every message is reported once to `onReport`.

```ts
const client = new OaeClient({ writeKey, url: "https://collect.example", onReport });
client.identify({ userId: "u1", traits: { plan: "pro" } });
client.track({ userId: "u1", event: "Order Completed", properties: { revenue: 42 } });
await client.close();
```

- **Node:** `identify` is not remembered, so each call names its user. Queued messages are sent when
  the process runs out of work; before `process.exit()` or on a signal, call `await client.close()`.
- **Browser:** `identify` is remembered until `reset()`. Calls are held in memory and nothing is
  sent or stored until `setConsent(true)` (or `consent: true`); `persistence: "localStorage"` then keeps
  the ids across pages. `setConsent(false)` drops what was held and erases the ids. Query strings and fragments are stripped from page
  addresses unless `keepQueryString: true`. `autoContext: false` leaves out the page address, user agent,
  locale and time zone. What is still queued when the page goes away is sent with `sendBeacon`.

Each client has a TCK adapter in its `tck/` folder.
