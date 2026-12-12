import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { metrics, trace } from "@opentelemetry/api";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OaeCloudEvent } from "@openanalyticsevents/server-core";
import { loadRegistry, lockRegistry } from "@openanalyticsevents/server-registry";
import { createCollectorApp, type Sink, type SourceConfig } from "../src/index.ts";
import { send } from "./helpers.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const REGISTRY_DIR = join(REPO_ROOT, "registry");
const TMP_BASE = join(REPO_ROOT, "work/tmp/collector-telemetry-test");
const WRITE_KEY = "wk_telemetry_test";
const TRACE_A = `00-${"1".repeat(32)}-${"a".repeat(16)}-01`;
const TRACE_B = `00-${"2".repeat(32)}-${"b".repeat(16)}-01`;
const TRACE_C = `00-${"3".repeat(32)}-${"c".repeat(16)}-01`;

let spanExporter: InMemorySpanExporter;
let tracerProvider: BasicTracerProvider;
let metricExporter: InMemoryMetricExporter;
let meterProvider: MeterProvider;
const createdDirs: string[] = [];

function basicAuth(): string {
  return `Basic ${Buffer.from(`${WRITE_KEY}:`, "utf8").toString("base64")}`;
}

const SOURCE: SourceConfig = {
  id: "web-main",
  writeKey: WRITE_KEY,
  allowedOrigins: [],
  unplannedMode: "allow",
  piiAction: "allow",
  keepIp: false,
  dlqOnReject: false,
};

function appFor(events: OaeCloudEvent[], registryDir = REGISTRY_DIR) {
  const sink: Sink = {
    name: "memory",
    required: true,
    async publish(batch) {
      events.push(...batch);
    },
    close() {
      return Promise.resolve();
    },
  };
  return createCollectorApp({
    registry: loadRegistry(registryDir),
    sources: [SOURCE],
    sinks: [sink],
    partitionSecret: "test-partition-secret",
    retry: { maxRetries: 0 },
  });
}

async function post(
  app: ReturnType<typeof createCollectorApp>,
  url: string,
  payload: unknown,
  headers: Record<string, string> = {},
) {
  return send(app, {
    method: "POST",
    url,
    headers: {
      authorization: basicAuth(),
      "content-type": "application/json",
      ...headers,
    },
    payload: JSON.stringify(payload),
  });
}

function orderCompleted(messageId: string): {
  type: "track";
  messageId?: string;
  userId: string;
  event: string;
  properties: {
    order_id: string;
    revenue: number;
    currency: string;
    item_count: number;
  };
  context?: Record<string, unknown>;
} {
  return {
    type: "track",
    messageId,
    userId: "telemetry-user-secret",
    event: "Order Completed",
    properties: {
      order_id: "o_1",
      revenue: 10,
      currency: "EUR",
      item_count: 1,
    },
  };
}

function consentRegistry(): string {
  mkdirSync(TMP_BASE, { recursive: true });
  const dir = mkdtempSync(`${TMP_BASE}/registry-`);
  createdDirs.push(dir);
  cpSync(REGISTRY_DIR, dir, { recursive: true });
  const path = join(dir, "events/track/order_completed/2.0.0.schema.json");
  const schema = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  schema["x-oae-consent"] = "analytics";
  writeFileSync(path, JSON.stringify(schema, null, 2));
  rmSync(join(dir, "registry.lock"), { force: true });
  lockRegistry(dir);
  return dir;
}

function counterValue(name: string): number {
  return metricExporter
    .getMetrics()
    .flatMap((resource) => resource.scopeMetrics)
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === name)
    .flatMap((metric) => metric.dataPoints as { value: unknown }[])
    .reduce(
      (total: number, point) => total + (typeof point.value === "number" ? point.value : 0),
      0,
    );
}

function histogramCount(name: string): number {
  return metricExporter
    .getMetrics()
    .flatMap((resource) => resource.scopeMetrics)
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === name)
    .flatMap((metric) => metric.dataPoints as { value: unknown }[])
    .reduce((total: number, point) => {
      const value = point.value;
      return (
        total +
        (value !== null && typeof value === "object" && "count" in value ? Number(value.count) : 0)
      );
    }, 0);
}

beforeEach(() => {
  spanExporter = new InMemorySpanExporter();
  tracerProvider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(spanExporter)],
  });
  trace.setGlobalTracerProvider(tracerProvider);
  metricExporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  meterProvider = new MeterProvider({
    readers: [new PeriodicExportingMetricReader({ exporter: metricExporter })],
  });
  metrics.setGlobalMeterProvider(meterProvider);
});

afterEach(async () => {
  trace.disable();
  metrics.disable();
  await tracerProvider.shutdown();
  await meterProvider.shutdown();
  while (createdDirs.length > 0) rmSync(createdDirs.pop()!, { recursive: true, force: true });
});

describe("C12 and collector telemetry", () => {
  it("C12: header wins, body is fallback, invalid values are ignored, and batch items keep their own context", async () => {
    const events: OaeCloudEvent[] = [];
    const app = appFor(events);
    try {
      const headerWins = orderCompleted("header-wins");
      headerWins.context = { traceparent: TRACE_B };
      expect((await post(app, "/v1/track", headerWins, { traceparent: TRACE_A })).statusCode).toBe(
        200,
      );
      expect(events[0]!.traceparent).toBe(TRACE_A);
      expect(events[0]!.data.context?.traceparent).toBeUndefined();

      const bodyFallback = orderCompleted("body-fallback");
      bodyFallback.context = { traceparent: TRACE_B };
      expect((await post(app, "/v1/track", bodyFallback)).statusCode).toBe(200);
      expect(events[1]!.traceparent).toBe(TRACE_B);

      const invalid = orderCompleted("invalid-trace");
      invalid.context = { traceparent: "invalid" };
      expect((await post(app, "/v1/track", invalid)).statusCode).toBe(200);
      expect(events[2]!.traceparent).toBeUndefined();

      const first = orderCompleted("batch-first");
      first.context = { traceparent: TRACE_B };
      const second = orderCompleted("batch-second");
      second.context = { traceparent: TRACE_C };
      expect(
        (await post(app, "/v1/batch", { batch: [first, second] }, { traceparent: TRACE_A }))
          .statusCode,
      ).toBe(200);
      expect(events.slice(3).map((event) => event.traceparent)).toEqual([TRACE_B, TRACE_C]);
      expect(events.slice(3).map((event) => event.data.context)).not.toContainEqual(
        expect.objectContaining({ traceparent: expect.anything() }),
      );

      const spans = spanExporter.getFinishedSpans();
      const headerRequest = spans.find((span) => span.name === "POST /v1/track")!;
      expect(headerRequest.parentSpanContext?.spanId).toBe("a".repeat(16));
      const batchPublish = spans.find(
        (span) => span.name === "publish memory" && span.links.length === 2,
      )!;
      expect(batchPublish.links.map((link) => link.context.traceId)).toEqual([
        "2".repeat(32),
        "3".repeat(32),
      ]);
    } finally {
      await app.close();
    }
  });

  it("exports request and publish spans without identifiers and records every collector instrument", async () => {
    const events: OaeCloudEvent[] = [];
    const app = appFor(events, consentRegistry());
    try {
      const accepted = orderCompleted("accepted");
      accepted.context = {
        consent: { analytics: true },
        sessionId: "session-1",
      };
      expect((await post(app, "/v1/track", accepted)).statusCode).toBe(200);
      expect((await post(app, "/v1/track", accepted)).statusCode).toBe(200);
      expect((await post(app, "/v1/identify", { type: "identify" })).statusCode).toBe(422);

      const generated = orderCompleted("");
      delete generated.messageId;
      generated.context = {
        consent: { analytics: true },
        traceparent: "invalid",
      };
      expect((await post(app, "/v1/track", generated)).statusCode).toBe(200);

      expect(
        (
          await post(app, "/v1/track", {
            type: "track",
            messageId: "deprecated",
            userId: "u_1",
            event: "Order Completed",
            properties: { order_id: "o_1", revenue: 10, currency: "EUR" },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await post(app, "/v1/track", {
            type: "track",
            messageId: "unplanned",
            userId: "u_1",
            event: "Unplanned Event",
          })
        ).statusCode,
      ).toBe(200);
      expect((await post(app, "/v1/track", orderCompleted("consent"))).statusCode).toBe(200);

      await meterProvider.forceFlush();
      expect(counterValue("oae.events.accepted")).toBe(4);
      expect(counterValue("oae.events.rejected")).toBe(1);
      expect(counterValue("oae.duplicates")).toBe(1);
      expect(counterValue("oae.generated_ids")).toBe(1);
      expect(counterValue("oae.deprecated_hits")).toBe(1);
      expect(counterValue("oae.consent_dropped")).toBe(1);
      expect(counterValue("oae.invalid_traceparent")).toBe(1);
      expect(histogramCount("oae.sink.publish.duration")).toBe(4);

      const spans = spanExporter.getFinishedSpans();
      const acceptedRequest = spans.find(
        (span) => span.name === "POST /v1/track" && span.attributes["oae.outcome"] === "accepted",
      );
      if (!acceptedRequest) {
        throw new Error(
          JSON.stringify(
            spans.map((span) => ({
              name: span.name,
              attributes: span.attributes,
            })),
          ),
        );
      }
      expect(acceptedRequest.attributes["oae.source_id"]).toBe("web-main");
      expect(acceptedRequest.attributes["oae.call"]).toBe("track");
      expect(acceptedRequest.attributes["session.id"]).toBe("session-1");
      const publish = spans.find((span) => span.name === "publish memory")!;
      expect(publish.attributes).toMatchObject({
        "messaging.operation.name": "publish",
        "messaging.destination.name": "memory",
        "cloudevents.event_id": "accepted",
        "cloudevents.event_source": "urn:oae:web-main",
        "cloudevents.event_spec_version": "1.0",
        "oae.source_id": "web-main",
        "oae.call": "track",
        "session.id": "session-1",
      });
      const attributes = JSON.stringify(spans.map((span) => span.attributes));
      expect(attributes).not.toContain("telemetry-user-secret");
      expect(attributes).not.toContain("partitionkey");
      expect(attributes).not.toContain("anonymousId");
      expect(attributes).not.toContain("userId");
    } finally {
      await app.close();
    }
  });
});

describe("telemetry attributes stay bounded", () => {
  it("keeps unknown paths and methods out of spans", async () => {
    const app = appFor([]);
    try {
      await send(app, {
        method: "GET",
        url: "/users/person@example.test",
        headers: {},
      });
      await send(app, { method: "person", url: "/__proto__", headers: {} });
      const spans = spanExporter.getFinishedSpans();
      expect(spans.map((span) => span.name)).toEqual(["GET", "HTTP"]);
      expect(JSON.stringify(spans.map((span) => span.attributes))).not.toContain("person");
    } finally {
      await app.close();
    }
  });

  it("counts every unplanned track event under one type", async () => {
    const app = appFor([]);
    try {
      for (const event of ["First Unplanned", "Second Unplanned"]) {
        await post(app, "/v1/track", { type: "track", userId: "u_1", event });
      }
      await meterProvider.forceFlush();
      const types = metricExporter
        .getMetrics()
        .flatMap((resource) => resource.scopeMetrics)
        .flatMap((scope) => scope.metrics)
        .filter((metric) => metric.descriptor.name === "oae.events.accepted")
        .flatMap((metric) => metric.dataPoints.map((point) => point.attributes.type));
      expect([...new Set(types)]).toEqual(["unplanned"]);
    } finally {
      await app.close();
    }
  });

  it("does not link a publish span to the trace context the request came with", async () => {
    const app = appFor([]);
    try {
      await post(app, "/v1/track", orderCompleted("same"), {
        traceparent: TRACE_A,
      });
      // Same trace, another span: still a different context from the request's.
      const other = orderCompleted("sibling");
      other.context = {
        traceparent: `00-${"1".repeat(32)}-${"d".repeat(16)}-01`,
      };
      await post(app, "/v1/batch", { batch: [other] }, { traceparent: TRACE_A });
      const links = spanExporter
        .getFinishedSpans()
        .filter((span) => span.name === "publish memory")
        .map((span) => span.links.map((link) => link.context.spanId));
      expect(links).toEqual([[], ["d".repeat(16)]]);
    } finally {
      await app.close();
    }
  });

  it("parents an optional sink's publish span to the request that enqueued it", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((done) => (release = done));
    const slow: Sink = {
      name: "slow",
      required: false,
      publish: () => blocked,
      close: () => Promise.resolve(),
    };
    const app = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [SOURCE],
      sinks: [slow],
      partitionSecret: "test-partition-secret",
    });
    await post(app, "/v1/track", orderCompleted("first"), {
      traceparent: TRACE_A,
    });
    await post(app, "/v1/track", orderCompleted("second"), {
      traceparent: TRACE_B,
    });
    release();
    await app.close();
    const spans = spanExporter.getFinishedSpans();
    const requestIds = spans
      .filter((span) => span.name === "POST /v1/track")
      .map((span) => span.spanContext().spanId);
    const parents = spans
      .filter((span) => span.name === "publish slow")
      .map((span) => span.parentSpanContext?.spanId);
    expect(parents).toEqual(requestIds);
  });
});
