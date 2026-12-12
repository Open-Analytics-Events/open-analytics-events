// A program that makes calls and simply ends: no flush and no close.
import { OaeClient } from "../../src/index.ts";

const client = new OaeClient({
  url: process.argv[2]!,
  writeKey: "test_key",
  flushIntervalMs: 60_000,
});
client.track({ userId: "user-1", event: "first" });
client.track({ userId: "user-1", event: "last" });
