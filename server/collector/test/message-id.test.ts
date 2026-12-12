import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRegistry } from "@openanalyticsevents/server-registry";
import { createCollectorApp, type Sink } from "../src/index.ts";
import { send } from "./helpers.ts";

const REGISTRY_DIR = join(resolve(import.meta.dirname, "../../.."), "registry");
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("CE-id", () => {
  it("generates a UUIDv7 for a message sent without a messageId", async () => {
    const ids: string[] = [];
    const sink: Sink = {
      name: "mem",
      required: true,
      async publish(events) {
        ids.push(...events.map((event) => event.id));
      },
      close: () => Promise.resolve(),
    };
    const app = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [
        {
          id: "web",
          writeKey: "wk",
          allowedOrigins: [],
          unplannedMode: "allow",
          piiAction: "hash",
          keepIp: false,
          dlqOnReject: false,
        },
      ],
      sinks: [sink],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
    });

    const response = await send(app, {
      method: "POST",
      url: "/v1/identify",
      payload: JSON.stringify({ userId: "u_1", writeKey: "wk" }),
    });

    expect(response.statusCode).toBe(200);
    expect(ids).toHaveLength(1);
    expect(ids[0]).toMatch(UUID_V7);
  });
});
