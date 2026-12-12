import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRegistry, lockRegistry } from "@openanalyticsevents/server-registry";
import { loadReceiverConfig, runReceiverTck, startSinkServer } from "@openanalyticsevents/testkit";
import { send } from "./helpers.ts";
import { createCollectorApp, createHttpSink, type Sink, type SourceConfig } from "../src/index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const REGISTRY_DIR = join(REPO_ROOT, "registry");
const TCK_REGISTRY_DIR = join(REPO_ROOT, "spec/tck/receiver/registry");
const TMP_BASE = join(REPO_ROOT, "work/tmp/collector-delivery-test");

function basicAuth(writeKey: string): string {
  return `Basic ${Buffer.from(`${writeKey}:`, "utf8").toString("base64")}`;
}

function buildCombinedTckRegistry(dir: string): string {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(join(REGISTRY_DIR, "core"), join(dir, "core"), { recursive: true });
  cpSync(join(TCK_REGISTRY_DIR, "events"), join(dir, "events"), { recursive: true });
  cpSync(join(TCK_REGISTRY_DIR, "plan.yaml"), join(dir, "plan.yaml"));
  lockRegistry(dir);
  return dir;
}

const DEFAULT_SOURCE: SourceConfig = {
  id: "web-main",
  writeKey: "wk_delivery",
  allowedOrigins: [],
  unplannedMode: "quarantine",
  piiAction: "hash",
  keepIp: false,
  dlqOnReject: false,
};

describe("Retry, optional sinks, dead letters, binary mode", () => {
  it("C10: batch with valid and invalid items returns 200 with rejected indexes and merges top-level context", async () => {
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
      sources: [DEFAULT_SOURCE],
      sinks: [sink],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
      retry: { baseDelayMs: 1 },
    });

    try {
      const res = await send(app, {
        method: "POST",
        url: "/v1/batch",
        headers: {
          authorization: basicAuth("wk_delivery"),
          "content-type": "application/json",
        },
        payload: JSON.stringify({
          context: { app: { name: "shop" }, locale: "en-US" },
          batch: [
            {
              type: "track",
              userId: "u_1",
              event: "Order Completed",
              properties: { order_id: "o_1", revenue: 12, currency: "USD" },
            },
            {
              type: "track",
              userId: "u_1",
              event: "Order Completed",
              properties: { order_id: "o_2" }, // missing required revenue/currency -> schema_violation
            },
            {
              type: "identify",
              userId: "u_2",
              context: { locale: "de-DE" },
            },
          ],
        }),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        success: true,
        rejected: [{ index: 1, code: "schema_violation" }],
      });
      expect(published).toHaveLength(2);
      const ev0 = published[0] as { data: { context?: Record<string, unknown> } };
      const ev1 = published[1] as { data: { context?: Record<string, unknown> } };
      expect(ev0.data.context).toMatchObject({ app: { name: "shop" }, locale: "en-US" });
      expect(ev1.data.context).toMatchObject({ app: { name: "shop" }, locale: "de-DE" });
    } finally {
      await app.close();
    }
  });

  it("C11: retries a required sink up to 3 times before answering 503 with Retry-After, and succeeds when a retry passes", async () => {
    let attempts = 0;
    const flakySink: Sink = {
      name: "flaky",
      required: true,
      async publish() {
        attempts++;
        if (attempts < 3) {
          throw new Error("transient failure");
        }
      },
      close: () => Promise.resolve(),
    };

    const appOk = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [DEFAULT_SOURCE],
      sinks: [flakySink],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
      retry: { baseDelayMs: 1 },
    });

    try {
      const res = await send(appOk, {
        method: "POST",
        url: "/v1/identify",
        headers: { authorization: basicAuth("wk_delivery"), "content-type": "application/json" },
        payload: JSON.stringify({ type: "identify", userId: "u_1" }),
      });
      expect(res.statusCode).toBe(200);
      expect(attempts).toBe(3);
    } finally {
      await appOk.close();
    }

    let failAttempts = 0;
    const alwaysFails: Sink = {
      name: "broken",
      required: true,
      async publish() {
        failAttempts++;
        throw new Error("permanent failure");
      },
      close: () => Promise.resolve(),
    };

    const appFail = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [DEFAULT_SOURCE],
      sinks: [alwaysFails],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
      retry: { baseDelayMs: 1 },
    });

    try {
      const res = await send(appFail, {
        method: "POST",
        url: "/v1/identify",
        headers: { authorization: basicAuth("wk_delivery"), "content-type": "application/json" },
        payload: JSON.stringify({ type: "identify", userId: "u_1" }),
      });
      expect(res.statusCode).toBe(503);
      expect(res.headers["retry-after"]).toBeDefined();
      expect(failAttempts).toBe(4); // 1 initial + 3 retries
    } finally {
      await appFail.close();
    }
  });

  it("a hanging optional sink does not delay the response, drops when queue is full, and drains on close", async () => {
    let releaseOptional!: () => void;
    const optionalGate = new Promise<void>((resolve) => {
      releaseOptional = resolve;
    });
    const delivered: unknown[] = [];
    const hangingOptional: Sink = {
      name: "opt-slow",
      required: false,
      async publish(events) {
        await optionalGate;
        delivered.push(...events);
      },
      close: () => Promise.resolve(),
    };

    const app = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [DEFAULT_SOURCE],
      sinks: [hangingOptional],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
      optionalQueueCapacity: 1,
      retry: { baseDelayMs: 1 },
    });

    const start = performance.now();
    // 1st request starts executing immediately in background worker (popped from queue).
    const r1 = await send(app, {
      method: "POST",
      url: "/v1/identify",
      headers: { authorization: basicAuth("wk_delivery"), "content-type": "application/json" },
      payload: JSON.stringify({ type: "identify", userId: "u_1" }),
    });
    // 2nd request fills the 1-slot queue.
    const r2 = await send(app, {
      method: "POST",
      url: "/v1/identify",
      headers: { authorization: basicAuth("wk_delivery"), "content-type": "application/json" },
      payload: JSON.stringify({ type: "identify", userId: "u_2" }),
    });
    // 3rd request overflows the bounded queue and is dropped & counted.
    const r3 = await send(app, {
      method: "POST",
      url: "/v1/identify",
      headers: { authorization: basicAuth("wk_delivery"), "content-type": "application/json" },
      payload: JSON.stringify({ type: "identify", userId: "u_3" }),
    });
    const elapsedMs = performance.now() - start;

    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(r3.statusCode).toBe(200);
    expect(elapsedMs).toBeLessThan(500);
    expect(delivered).toHaveLength(0);
    expect(app.stats.optionalDropped).toBe(1);

    // Release the hanging optional sink and verify close() drains all queued items.
    releaseOptional();
    await app.close();
    expect(delivered).toHaveLength(2);
  });

  it("a failing dead-letter sink answers 503 for quarantined events", async () => {
    let dlqAttempts = 0;
    const failingDlq: Sink = {
      name: "dlq",
      required: false, // Even if marked optional, a configured DLQ is required for quarantined events
      deadLetter: true,
      async publish() {
        dlqAttempts++;
        throw new Error("dlq down");
      },
      close: () => Promise.resolve(),
    };

    const app = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [DEFAULT_SOURCE],
      sinks: [failingDlq],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
      retry: { baseDelayMs: 1 },
    });

    try {
      const res = await send(app, {
        method: "POST",
        url: "/v1/track",
        headers: { authorization: basicAuth("wk_delivery"), "content-type": "application/json" },
        payload: JSON.stringify({
          type: "track",
          userId: "u_1",
          event: "Unplanned Event",
        }),
      });
      expect(res.statusCode).toBe(503);
      expect(res.headers["retry-after"]).toBeDefined();
      expect(dlqAttempts).toBe(4);
    } finally {
      await app.close();
    }
  });

  it.each(["binary", "structured"] as const)(
    "passes every core receiver TCK case with the collector http sink in %s mode",
    async (contentMode) => {
      const tckRegDir = buildCombinedTckRegistry(join(TMP_BASE, `tck-registry-${contentMode}`));
      const config = loadReceiverConfig();
      const sinkServer = await startSinkServer();

      const httpSink = createHttpSink({
        name: `tck-http-${contentMode}`,
        url: sinkServer.url,
        required: true,
        contentMode,
      });

      const app = createCollectorApp({
        registry: loadRegistry(tckRegDir),
        sources: [
          {
            id: config.sourceId,
            writeKey: config.writeKey,
            allowedOrigins: [],
            unplannedMode: "quarantine",
            piiAction: "hash",
            keepIp: false,
            dlqOnReject: false,
          },
        ],
        sinks: [httpSink],
        partitionSecret: config.partitionSecret,
        piiSecret: "test-pii-secret",
      });

      const receiverUrl = await app.listen({ host: "127.0.0.1", port: 0 });
      try {
        const report = await runReceiverTck({
          receiverUrl,
          sink: sinkServer,
          profiles: ["core"],
          config,
        });
        expect(report.results.length).toBeGreaterThanOrEqual(7);
        expect(report.results.filter((r) => !r.passed)).toEqual([]);
        expect(sinkServer.problems).toEqual([]);
      } finally {
        await app.close();
        await sinkServer.close();
        rmSync(tckRegDir, { recursive: true, force: true });
      }
    },
  );
});
