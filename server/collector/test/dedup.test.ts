import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRegistry } from "@openanalyticsevents/server-registry";
import { send } from "./helpers.ts";
import { createCollectorApp, parseDurationMs, type Sink, type SourceConfig } from "../src/index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const REGISTRY_DIR = join(REPO_ROOT, "registry");

function basicAuth(writeKey: string): string {
  return `Basic ${Buffer.from(`${writeKey}:`, "utf8").toString("base64")}`;
}

const SOURCE_A: SourceConfig = {
  id: "web-a",
  writeKey: "wk_a",
  allowedOrigins: [],
  unplannedMode: "allow",
  piiAction: "hash",
  keepIp: false,
  dlqOnReject: false,
};

const SOURCE_B: SourceConfig = {
  id: "web-b",
  writeKey: "wk_b",
  allowedOrigins: [],
  unplannedMode: "allow",
  piiAction: "hash",
  keepIp: false,
  dlqOnReject: false,
};

describe("Deduplication in the memory store (C7)", () => {
  it("C7: duplicate (source, id) publishes once and answers 200 twice", async () => {
    const published: unknown[] = [];
    const sink: Sink = {
      name: "mem",
      required: true,
      async publish(events) {
        published.push(...events);
      },
      close: () => Promise.resolve(),
    };

    const app = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [SOURCE_A, SOURCE_B],
      sinks: [sink],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
    });

    try {
      const payload = JSON.stringify({
        type: "identify",
        userId: "u_1",
        messageId: "msg-dup-1",
      });
      const r1 = await send(app, {
        method: "POST",
        url: "/v1/identify",
        headers: { authorization: basicAuth("wk_a"), "content-type": "application/json" },
        payload,
      });
      const r2 = await send(app, {
        method: "POST",
        url: "/v1/identify",
        headers: { authorization: basicAuth("wk_a"), "content-type": "application/json" },
        payload,
      });
      expect(r1.statusCode).toBe(200);
      expect(r2.statusCode).toBe(200);
      expect(published).toHaveLength(1);
      expect(app.stats.dedupDropped).toBe(1);

      // Same messageId from a different source is NOT a duplicate.
      const r3 = await send(app, {
        method: "POST",
        url: "/v1/identify",
        headers: { authorization: basicAuth("wk_b"), "content-type": "application/json" },
        payload,
      });
      expect(r3.statusCode).toBe(200);
      expect(published).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it("C7: a failed publish (503) records no dedup key, so a retry publishes once", async () => {
    let shouldFail = true;
    const published: unknown[] = [];
    const sink: Sink = {
      name: "flaky",
      required: true,
      async publish(events) {
        if (shouldFail) {
          throw new Error("sink down");
        }
        published.push(...events);
      },
      close: () => Promise.resolve(),
    };

    const app = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [SOURCE_A],
      sinks: [sink],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
      retry: { maxRetries: 0, baseDelayMs: 1 },
    });

    try {
      const payload = JSON.stringify({
        type: "identify",
        userId: "u_1",
        messageId: "msg-retry-1",
      });

      const r1 = await send(app, {
        method: "POST",
        url: "/v1/identify",
        headers: { authorization: basicAuth("wk_a"), "content-type": "application/json" },
        payload,
      });
      expect(r1.statusCode).toBe(503);
      expect(published).toHaveLength(0);

      // Sink recovers; retry succeeds and publishes once.
      shouldFail = false;
      const r2 = await send(app, {
        method: "POST",
        url: "/v1/identify",
        headers: { authorization: basicAuth("wk_a"), "content-type": "application/json" },
        payload,
      });
      expect(r2.statusCode).toBe(200);
      expect(published).toHaveLength(1);

      // A third send is now deduplicated.
      const r3 = await send(app, {
        method: "POST",
        url: "/v1/identify",
        headers: { authorization: basicAuth("wk_a"), "content-type": "application/json" },
        payload,
      });
      expect(r3.statusCode).toBe(200);
      expect(published).toHaveLength(1);
      expect(app.stats.dedupDropped).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("deduplicates within a batch and across batches, and expires entries after TTL", async () => {
    let nowMs = Date.parse("2026-12-12T12:00:00.000Z");
    const published: unknown[] = [];
    const sink: Sink = {
      name: "mem",
      required: true,
      async publish(events) {
        published.push(...events);
      },
      close: () => Promise.resolve(),
    };

    const app = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [SOURCE_A],
      sinks: [sink],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
      dedupTtlMs: parseDurationMs("10m"),
      now: () => new Date(nowMs),
    });

    try {
      const r1 = await send(app, {
        method: "POST",
        url: "/v1/batch",
        headers: { authorization: basicAuth("wk_a"), "content-type": "application/json" },
        payload: JSON.stringify({
          batch: [
            { type: "identify", userId: "u_1", messageId: "b-1" },
            { type: "identify", userId: "u_1", messageId: "b-1" },
          ],
        }),
      });
      expect(r1.statusCode).toBe(200);
      expect(published).toHaveLength(1);
      expect(app.stats.dedupDropped).toBe(1);

      // Advance past 10m TTL -> accepted again.
      nowMs += 11 * 60 * 1000;
      const r2 = await send(app, {
        method: "POST",
        url: "/v1/identify",
        headers: { authorization: basicAuth("wk_a"), "content-type": "application/json" },
        payload: JSON.stringify({ type: "identify", userId: "u_1", messageId: "b-1" }),
      });
      expect(r2.statusCode).toBe(200);
      expect(published).toHaveLength(2);
    } finally {
      await app.close();
    }
  });
});
