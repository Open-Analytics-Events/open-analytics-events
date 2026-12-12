import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRegistry } from "@openanalyticsevents/server-registry";
import { startSinkServer } from "@openanalyticsevents/testkit";
import { send } from "./helpers.ts";
import {
  createCollectorApp,
  createHttpSink,
  MemoryDedupStore,
  type CollectorApp,
  type Sink,
  type SourceConfig,
} from "../src/index.ts";

const REGISTRY_DIR = resolve(import.meta.dirname, "../../../registry");

const SOURCE: SourceConfig = {
  id: "web-main",
  writeKey: "wk_failures",
  allowedOrigins: [],
  unplannedMode: "allow",
  piiAction: "hash",
  keepIp: false,
  dlqOnReject: false,
};

function app(sinks: readonly Sink[]): CollectorApp {
  return createCollectorApp({
    registry: loadRegistry(REGISTRY_DIR),
    sources: [SOURCE],
    sinks,
    partitionSecret: "test-secret",
    piiSecret: "test-pii-secret",
    retry: { baseDelayMs: 1 },
  });
}

function identify(target: CollectorApp, messageId: string) {
  return send(target, {
    method: "POST",
    url: "/v1/identify",
    headers: {
      authorization: `Basic ${Buffer.from("wk_failures:").toString("base64")}`,
      "content-type": "application/json",
    },
    payload: JSON.stringify({ type: "identify", userId: "u_1", messageId }),
  });
}

function sink(name: string, required: boolean, publish: Sink["publish"], log?: string[]): Sink {
  return {
    name,
    required,
    deadLetter: false,
    publish,
    close: () => {
      log?.push(`close ${name}`);
      return Promise.resolve();
    },
  };
}

function gate(): { open: () => void; opened: Promise<void> } {
  let open!: () => void;
  const opened = new Promise<void>((done) => {
    open = done;
  });
  return { open, opened };
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}/events`;
}

describe("delivery under failure", () => {
  it("answers 503 when a required http sink never responds", async () => {
    const silent = createServer(() => undefined);
    const url = await listen(silent);
    const target = app([createHttpSink({ name: "silent", url, timeoutMs: 50 })]);
    try {
      const res = await identify(target, "m-timeout");
      expect(res.statusCode).toBe(503);
    } finally {
      await target.close();
      silent.closeAllConnections();
      silent.close();
    }
  });

  it("keeps publishing to one optional sink while another hangs", async () => {
    const hang = gate();
    const delivered = gate();
    const target = app([
      sink("hanging", false, () => hang.opened),
      sink("healthy", false, () => {
        delivered.open();
        return Promise.resolve();
      }),
    ]);
    expect((await identify(target, "m-lane")).statusCode).toBe(200);
    await delivered.opened;
    hang.open();
    await target.close();
  });

  it("closes a replaced sink only after its requests and queued publishes are done", async () => {
    const log: string[] = [];
    const started = gate();
    const release = gate();
    const slow = sink(
      "slow",
      true,
      async () => {
        started.open();
        await release.opened;
        log.push("required published");
      },
      log,
    );
    const extra = sink(
      "extra",
      false,
      () => {
        log.push("optional published");
        return Promise.resolve();
      },
      log,
    );
    const target = app([slow, extra]);
    const response = identify(target, "m-reload");
    await started.opened;
    const reloaded = target.reload({ sinks: [] });
    release.open();
    expect((await response).statusCode).toBe(200);
    await reloaded;
    expect(log).toEqual(["required published", "optional published", "close slow", "close extra"]);
    await target.close();
  });

  it("delivers a messageId with a lone surrogate in binary mode", async () => {
    const server = await startSinkServer();
    const target = app([createHttpSink({ name: "http", url: server.url })]);
    try {
      expect((await identify(target, "m-\ud800")).statusCode).toBe(200);
      expect(server.events.map((event) => event.id)).toEqual(["m-�"]);
    } finally {
      await target.close();
      await server.close();
    }
  });
});

describe("memory dedup store bounds", () => {
  it("drops the oldest key when full and expired keys on the next record", () => {
    let nowMs = 0;
    const store = new MemoryDedupStore({ maxEntries: 2, ttlMs: 100, now: () => new Date(nowMs) });
    store.record("s", "a");
    store.record("s", "b");
    store.record("s", "c");
    expect([store.has("s", "a"), store.has("s", "b"), store.size]).toEqual([false, true, 2]);
    nowMs = 100;
    store.record("s", "d");
    expect(store.size).toBe(1);
  });
});
