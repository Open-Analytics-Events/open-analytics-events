import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Analytics as SegmentAnalytics } from "@segment/analytics-node";
import RudderAnalytics from "@rudderstack/rudder-sdk-node";
import { loadRegistry } from "@openanalyticsevents/server-registry";
import type { OaeCloudEvent } from "@openanalyticsevents/server-core";
import { createCollectorApp } from "../src/app.ts";
import type { Sink, SourceConfig } from "../src/types.ts";

const REGISTRY_DIR = resolve(import.meta.dirname, "../../../registry");
const WRITE_KEY = "compat-write-key";
const PARTITION_SECRET = "0".repeat(64);

function createMemorySink(received: OaeCloudEvent[]): Sink {
  return {
    name: "memory",
    required: true,
    async publish(events: readonly OaeCloudEvent[]): Promise<void> {
      received.push(...events);
    },
    close(): Promise<void> {
      return Promise.resolve();
    },
  };
}

async function startCompatCollector(): Promise<{
  url: string;
  received: OaeCloudEvent[];
  close: () => Promise<void>;
}> {
  const received: OaeCloudEvent[] = [];
  const registry = loadRegistry(REGISTRY_DIR);
  const sources: SourceConfig[] = [
    {
      id: "compat-src",
      writeKey: WRITE_KEY,
      allowedOrigins: [],
      unplannedMode: "quarantine",
      piiAction: "allow",
      keepIp: false,
      dlqOnReject: false,
    },
  ];
  const app = createCollectorApp({
    registry,
    sources,
    sinks: [createMemorySink(received)],
    partitionSecret: PARTITION_SECRET,
  });
  const url = await app.listen();
  return {
    url,
    received,
    async close(): Promise<void> {
      await app.close();
    },
  };
}

describe("C17: unmodified third-party Node clients", () => {
  it("accepts identify and track from @segment/analytics-node pointed at the collector host", async () => {
    const collector = await startCompatCollector();
    try {
      const client = new SegmentAnalytics({
        writeKey: WRITE_KEY,
        host: collector.url,
        flushAt: 2,
        flushInterval: 10_000,
      });

      client.identify({
        userId: "user-seg-1",
        traits: { plan: "pro" },
      });
      client.track({
        userId: "user-seg-1",
        event: "Order Completed",
        properties: {
          order_id: "ord-seg-1",
          revenue: 42.5,
          currency: "USD",
          item_count: 2,
        },
      });

      await client.closeAndFlush();

      expect(collector.received).toHaveLength(2);
      const identifyEvent = collector.received.find(
        (e) => e.type === "io.openanalyticsevents.identify.v1",
      );
      const trackEvent = collector.received.find(
        (e) => e.type === "io.openanalyticsevents.track.order_completed.v2",
      );

      expect(identifyEvent).toBeDefined();
      expect(identifyEvent?.source).toBe("urn:oae:compat-src");
      expect(identifyEvent?.data).toMatchObject({
        userId: "user-seg-1",
        traits: { plan: "pro" },
      });

      expect(trackEvent).toBeDefined();
      expect(trackEvent?.source).toBe("urn:oae:compat-src");
      expect(trackEvent?.data).toMatchObject({
        userId: "user-seg-1",
        event: "Order Completed",
        properties: {
          order_id: "ord-seg-1",
          revenue: 42.5,
          currency: "USD",
          item_count: 2,
        },
      });
    } finally {
      await collector.close();
    }
  });

  it("accepts identify and track from @rudderstack/rudder-sdk-node pointed at the collector host", async () => {
    const collector = await startCompatCollector();
    try {
      const client = new RudderAnalytics(WRITE_KEY, {
        dataPlaneUrl: collector.url,
        flushAt: 2,
        flushInterval: 10_000,
        // RudderStack enables Content-Encoding: gzip by default; gzip ingest is not in OAE v1.
        gzip: false,
      });

      client.identify({
        userId: "user-rudder-1",
        traits: { plan: "pro" },
      });
      client.track({
        userId: "user-rudder-1",
        event: "Order Completed",
        properties: {
          order_id: "ord-rudder-1",
          revenue: 19.99,
          currency: "EUR",
          item_count: 1,
        },
      });

      await client.flush();

      expect(collector.received).toHaveLength(2);
      const identifyEvent = collector.received.find(
        (e) => e.type === "io.openanalyticsevents.identify.v1",
      );
      const trackEvent = collector.received.find(
        (e) => e.type === "io.openanalyticsevents.track.order_completed.v2",
      );

      expect(identifyEvent).toBeDefined();
      expect(identifyEvent?.source).toBe("urn:oae:compat-src");
      expect(identifyEvent?.data).toMatchObject({
        userId: "user-rudder-1",
        traits: { plan: "pro" },
      });

      expect(trackEvent).toBeDefined();
      expect(trackEvent?.source).toBe("urn:oae:compat-src");
      expect(trackEvent?.data).toMatchObject({
        userId: "user-rudder-1",
        event: "Order Completed",
        properties: {
          order_id: "ord-rudder-1",
          revenue: 19.99,
          currency: "EUR",
          item_count: 1,
        },
      });
    } finally {
      await collector.close();
    }
  });
});
