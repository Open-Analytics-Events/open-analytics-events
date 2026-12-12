import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { send } from "./helpers.ts";
import { loadRegistry, lockRegistry } from "@openanalyticsevents/server-registry";
import { loadReceiverConfig, runReceiverTck, startSinkServer } from "@openanalyticsevents/testkit";
import { sendEvent as sendNodeExample } from "../../../examples/node/send.ts";
import {
  createCollectorApp,
  createHttpSink,
  createNdjsonSink,
  type CollectorLoggerStream,
  type Sink,
  type SourceConfig,
} from "../src/index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const REGISTRY_DIR = join(REPO_ROOT, "registry");
const TCK_REGISTRY_DIR = join(REPO_ROOT, "spec/tck/receiver/registry");
const TMP_BASE = join(REPO_ROOT, "work/tmp/collector-publish-test");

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

describe("Publish", () => {
  it("passes the track receiver TCK cases via HTTP structured-mode sink", async () => {
    const tckRegDir = buildCombinedTckRegistry(join(TMP_BASE, "tck-registry"));
    const config = loadReceiverConfig();
    const sinkServer = await startSinkServer();

    const httpSink = createHttpSink({
      name: "tck-http",
      url: sinkServer.url,
      required: true,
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
      const trackResults = report.results.filter((r) => r.id.startsWith("receiver-track-"));
      expect(trackResults.length).toBeGreaterThanOrEqual(1);
      const trackFailures = trackResults.filter((r) => !r.passed);
      expect(trackFailures).toEqual([]);
      expect(trackResults.some((r) => r.id === "receiver-track-order-completed")).toBe(true);
    } finally {
      await app.close();
      await sinkServer.close();
      rmSync(tckRegDir, { recursive: true, force: true });
    }
  });

  it("routes a quarantined event to the dead-letter ndjson sink and no main sink", async () => {
    const outDir = join(TMP_BASE, "dlq-test");
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    const mainPath = join(outDir, "main.ndjson");
    const dlqPath = join(outDir, "dlq.ndjson");

    const mainSink = createNdjsonSink({ name: "main", path: mainPath, required: true });
    const dlqSink = createNdjsonSink({
      name: "dlq",
      path: dlqPath,
      required: true,
      deadLetter: true,
    });

    const source: SourceConfig = {
      id: "web-main",
      writeKey: "wk_dlq",
      allowedOrigins: [],
      unplannedMode: "quarantine",
      piiAction: "hash",
      keepIp: false,
      dlqOnReject: false,
    };

    const app = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [source],
      sinks: [mainSink, dlqSink],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
    });

    try {
      // Unplanned event -> quarantine -> DLQ only
      const res = await send(app, {
        method: "POST",
        url: "/v1/track",
        headers: {
          authorization: basicAuth("wk_dlq"),
          "content-type": "application/json",
        },
        payload: JSON.stringify({
          type: "track",
          userId: "u_1",
          event: "Unplanned Click",
          properties: { x: 1 },
        }),
      });
      expect(res.statusCode).toBe(200);

      // Planned event -> main sink only
      const plannedRes = await send(app, {
        method: "POST",
        url: "/v1/track",
        headers: {
          authorization: basicAuth("wk_dlq"),
          "content-type": "application/json",
        },
        payload: JSON.stringify({
          type: "track",
          userId: "u_1",
          event: "Order Completed",
          properties: { order_id: "o_1", revenue: 10, currency: "EUR" },
        }),
      });
      expect(plannedRes.statusCode).toBe(200);

      const mainLines = readFileSync(mainPath, "utf8").trim().split("\n");
      const dlqLines = readFileSync(dlqPath, "utf8").trim().split("\n");
      expect(mainLines).toHaveLength(1);
      expect(dlqLines).toHaveLength(1);

      const mainEv = JSON.parse(mainLines[0]!);
      const dlqEv = JSON.parse(dlqLines[0]!);
      expect(mainEv.data.event).toBe("Order Completed");
      expect(dlqEv.data.event).toBe("Unplanned Click");
      expect(dlqEv.dlqreason).toBe("unplanned_event");
    } finally {
      await app.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("with no dead-letter sink in quarantine mode: warns at start, drops event, counts it, reaches no sink", async () => {
    const logLines: string[] = [];
    const stream: CollectorLoggerStream = { write: (msg) => logLines.push(msg) };
    const published: unknown[] = [];
    const mainSink: Sink = {
      name: "main",
      required: true,
      async publish(events) {
        published.push(...events);
      },
      close() {
        return Promise.resolve();
      },
    };

    const app = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [
        {
          id: "web-main",
          writeKey: "wk_nodlq",
          allowedOrigins: [],
          unplannedMode: "quarantine",
          piiAction: "hash",
          keepIp: false,
          dlqOnReject: false,
        },
      ],
      sinks: [mainSink],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
      logger: { stream, level: "warn" },
    });

    try {
      expect(logLines.some((l) => l.includes("without a dead-letter sink"))).toBe(true);

      const res = await send(app, {
        method: "POST",
        url: "/v1/track",
        headers: {
          authorization: basicAuth("wk_nodlq"),
          "content-type": "application/json",
        },
        payload: JSON.stringify({
          type: "track",
          userId: "u_1",
          event: "Unplanned Event",
        }),
      });
      expect(res.statusCode).toBe(200);
      expect(published).toHaveLength(0);
      expect(app.stats.quarantineDropped).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("returns 503 with Retry-After when a required sink fails, and 200 when an optional sink fails", async () => {
    const failingRequired: Sink = {
      name: "req-fail",
      required: true,
      async publish() {
        throw new Error("boom");
      },
      close() {
        return Promise.resolve();
      },
    };
    const appReq = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [
        {
          id: "web-main",
          writeKey: "wk_1",
          allowedOrigins: [],
          unplannedMode: "allow",
          piiAction: "hash",
          keepIp: false,
          dlqOnReject: false,
        },
      ],
      sinks: [failingRequired],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
    });

    try {
      const res = await send(appReq, {
        method: "POST",
        url: "/v1/identify",
        headers: { authorization: basicAuth("wk_1"), "content-type": "application/json" },
        payload: JSON.stringify({ type: "identify", userId: "u_1" }),
      });
      expect(res.statusCode).toBe(503);
      expect(res.headers["retry-after"]).toBeDefined();
    } finally {
      await appReq.close();
    }

    const failingOptional: Sink = {
      name: "opt-fail",
      required: false,
      async publish() {
        throw new Error("boom");
      },
      close() {
        return Promise.resolve();
      },
    };
    const appOpt = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [
        {
          id: "web-main",
          writeKey: "wk_1",
          allowedOrigins: [],
          unplannedMode: "allow",
          piiAction: "hash",
          keepIp: false,
          dlqOnReject: false,
        },
      ],
      sinks: [failingOptional],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
    });

    try {
      const res = await send(appOpt, {
        method: "POST",
        url: "/v1/identify",
        headers: { authorization: basicAuth("wk_1"), "content-type": "application/json" },
        payload: JSON.stringify({ type: "identify", userId: "u_1" }),
      });
      expect(res.statusCode).toBe(200);
    } finally {
      await appOpt.close();
    }
  });

  it("delivers from the Node TypeScript example to the collector as a valid CloudEvent", async () => {
    const sinkServer = await startSinkServer();
    const app = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [
        {
          id: "web-main",
          writeKey: "tck_write_key",
          allowedOrigins: [],
          unplannedMode: "allow",
          piiAction: "hash",
          keepIp: false,
          dlqOnReject: false,
        },
      ],
      sinks: [createHttpSink({ name: "http", url: sinkServer.url, required: true })],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
    });

    const url = await app.listen({ host: "127.0.0.1", port: 0 });
    try {
      await sendNodeExample(url);
      expect(sinkServer.problems).toEqual([]);
      expect(sinkServer.events).toHaveLength(1);
      expect((sinkServer.events[0]?.data as Record<string, unknown>)?.event).toBe(
        "Node Quickstart",
      );
    } finally {
      await app.close();
      await sinkServer.close();
    }
  });
});
