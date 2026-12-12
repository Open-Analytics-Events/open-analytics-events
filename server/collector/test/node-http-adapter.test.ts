import { connect } from "node:net";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRegistry } from "@openanalyticsevents/server-registry";
import type { OaeCloudEvent } from "@openanalyticsevents/server-core";
import { createNodeHttpAdapter } from "../src/adapters/node-http.ts";
import type { CollectorRequest } from "../src/contract.ts";
import { createCollectorHandler } from "../src/handler.ts";
import type { Sink, SourceConfig } from "../src/types.ts";

const REGISTRY_DIR = resolve(import.meta.dirname, "../../../registry");

function parsePort(url: string): number {
  return Number(new URL(url).port);
}

describe("node:http adapter", () => {
  it("rejects Content-Length over the limit with 413 before reading the body", async () => {
    let handlerCalled = false;
    const adapter = createNodeHttpAdapter(
      async () => {
        handlerCalled = true;
        return { status: 200, headers: {}, body: Buffer.alloc(0) };
      },
      { maxRequestBytes: 128 },
    );

    const url = await adapter.listen();
    try {
      const responseText = await new Promise<string>((resolveRes, reject) => {
        const socket = connect({ host: "127.0.0.1", port: parsePort(url) }, () => {
          // Send only headers with Content-Length > 128 and NO body bytes.
          socket.write(
            "POST /v1/track HTTP/1.1\r\n" +
              "Host: 127.0.0.1\r\n" +
              "Content-Type: application/json\r\n" +
              "Content-Length: 9999\r\n" +
              "\r\n",
          );
        });
        let data = "";
        socket.on("data", (chunk) => {
          data += chunk.toString("utf8");
        });
        socket.on("end", () => resolveRes(data));
        socket.on("close", () => resolveRes(data));
        socket.on("error", reject);
      });

      expect(handlerCalled).toBe(false);
      expect(responseText).toContain("HTTP/1.1 413");
      expect(responseText).toContain("application/problem+json");
      expect(responseText).toContain('"code":"payload_too_large"');
    } finally {
      await adapter.close();
    }
  });

  it("rejects a chunked body that passes the limit mid-stream with 413 and closes the connection", async () => {
    let handlerCalled = false;
    const adapter = createNodeHttpAdapter(
      async () => {
        handlerCalled = true;
        return { status: 200, headers: {}, body: Buffer.alloc(0) };
      },
      { maxRequestBytes: 64 },
    );

    const url = await adapter.listen();
    try {
      const { responseText, closed } = await new Promise<{ responseText: string; closed: boolean }>(
        (resolveRes, reject) => {
          const socket = connect({ host: "127.0.0.1", port: parsePort(url) }, () => {
            const chunk1 = "a".repeat(40);
            const chunk2 = "b".repeat(40);
            socket.write(
              "POST /v1/track HTTP/1.1\r\n" +
                "Host: 127.0.0.1\r\n" +
                "Content-Type: application/json\r\n" +
                "Transfer-Encoding: chunked\r\n" +
                "\r\n" +
                `${chunk1.length.toString(16)}\r\n${chunk1}\r\n` +
                `${chunk2.length.toString(16)}\r\n${chunk2}\r\n`,
            );
          });
          let data = "";
          socket.on("data", (chunk) => {
            data += chunk.toString("utf8");
          });
          socket.on("close", () => resolveRes({ responseText: data, closed: true }));
          socket.on("error", (err) => {
            // ECONNRESET after 413 is acceptable if we already received the response
            if (data.includes("413")) {
              resolveRes({ responseText: data, closed: true });
            } else {
              reject(err);
            }
          });
        },
      );

      expect(handlerCalled).toBe(false);
      expect(closed).toBe(true);
      expect(responseText).toContain("HTTP/1.1 413");
      expect(responseText).toContain('"code":"payload_too_large"');
    } finally {
      await adapter.close();
    }
  });

  it("delivers text/plain and application/json bodies as raw bytes", async () => {
    const received: { contentType: string | undefined; body: Buffer }[] = [];
    const adapter = createNodeHttpAdapter(async (req) => {
      received.push({ contentType: req.headers["content-type"], body: req.body });
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from('{"ok":true}', "utf8"),
      };
    });

    const url = await adapter.listen();
    try {
      const jsonPayload = '{"type":"track","n":9007199254740993}';
      const res1 = await fetch(`${url}/v1/track`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: jsonPayload,
      });
      expect(res1.status).toBe(200);

      const textPayload = '{"type":"track","event":"Beacon"}';
      const res2 = await fetch(`${url}/v1/track`, {
        method: "POST",
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: textPayload,
      });
      expect(res2.status).toBe(200);

      expect(received).toHaveLength(2);
      expect(received[0]?.contentType).toBe("application/json");
      expect(received[0]?.body.toString("utf8")).toBe(jsonPayload);
      expect(received[1]?.contentType).toBe("text/plain; charset=utf-8");
      expect(received[1]?.body.toString("utf8")).toBe(textPayload);
    } finally {
      await adapter.close();
    }
  });

  it("uses default timeouts (10 s, 30 s, 65 s) and cuts off slow headers and slow bodies when overridden", async () => {
    const defaultAdapter = createNodeHttpAdapter(async () => ({
      status: 200,
      headers: {},
      body: Buffer.alloc(0),
    }));
    expect(defaultAdapter.server.headersTimeout).toBe(10_000);
    expect(defaultAdapter.server.requestTimeout).toBe(30_000);
    expect(defaultAdapter.server.keepAliveTimeout).toBe(65_000);
    expect(defaultAdapter.server.keepAliveTimeout).toBeGreaterThan(60_000);

    // Slow headers cutoff
    const slowHeadersAdapter = createNodeHttpAdapter(
      async () => ({ status: 200, headers: {}, body: Buffer.alloc(0) }),
      { headersTimeoutMs: 120, requestTimeoutMs: 500, keepAliveTimeoutMs: 1_000 },
    );
    expect(slowHeadersAdapter.server.headersTimeout).toBe(120);
    expect(slowHeadersAdapter.server.requestTimeout).toBe(500);
    expect(slowHeadersAdapter.server.keepAliveTimeout).toBe(1_000);

    const url1 = await slowHeadersAdapter.listen();
    try {
      const closed = await new Promise<boolean>((resolveRes) => {
        const socket = connect({ host: "127.0.0.1", port: parsePort(url1) }, () => {
          // Incomplete headers, never terminated with \r\n\r\n
          socket.write("POST /v1/track HTTP/1.1\r\nHost: 127.0.0.1\r\n");
        });
        socket.resume();
        socket.on("close", () => resolveRes(true));
        socket.on("error", () => resolveRes(true));
      });
      expect(closed).toBe(true);
    } finally {
      await slowHeadersAdapter.close();
    }

    // Slow body cutoff
    const slowBodyAdapter = createNodeHttpAdapter(
      async () => ({ status: 200, headers: {}, body: Buffer.alloc(0) }),
      { headersTimeoutMs: 100, requestTimeoutMs: 150 },
    );
    const url2 = await slowBodyAdapter.listen();
    try {
      const closed = await new Promise<boolean>((resolveRes) => {
        const socket = connect({ host: "127.0.0.1", port: parsePort(url2) }, () => {
          socket.write(
            "POST /v1/track HTTP/1.1\r\n" +
              "Host: 127.0.0.1\r\n" +
              "Content-Type: application/json\r\n" +
              "Content-Length: 100\r\n" +
              "\r\n" +
              '{"partial":',
          );
        });
        socket.resume();
        socket.on("close", () => resolveRes(true));
        socket.on("error", () => resolveRes(true));
      });
      expect(closed).toBe(true);
    } finally {
      await slowBodyAdapter.close();
    }
  });

  it("close() finishes an in-flight request and closes idle connections", async () => {
    let releaseRequest!: () => void;
    let requestStarted!: () => void;
    const startedPromise = new Promise<void>((r) => {
      requestStarted = r;
    });
    const gatePromise = new Promise<void>((r) => {
      releaseRequest = r;
    });

    const adapter = createNodeHttpAdapter(async (req) => {
      if (req.path === "/slow") {
        requestStarted();
        await gatePromise;
      }
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from('{"done":true}', "utf8"),
      };
    });

    const url = await adapter.listen();

    // Open an idle keep-alive connection first
    const idleSocket = connect({ host: "127.0.0.1", port: parsePort(url) });
    await new Promise<void>((resolveConn) => {
      idleSocket.once("connect", () => {
        idleSocket.write(
          "GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n",
        );
      });
      idleSocket.once("data", () => resolveConn());
    });
    const idleClosed = new Promise<boolean>((resolveClosed) => {
      idleSocket.once("close", () => resolveClosed(true));
    });

    // Start an in-flight request
    const inFlightPromise = fetch(`${url}/slow`);
    await startedPromise;

    // Begin closing while request is in flight
    let closeDone = false;
    const closePromise = adapter.close().then(() => {
      closeDone = true;
    });

    // Idle connection should be closed promptly, while close() waits for the in-flight request
    expect(await idleClosed).toBe(true);
    expect(closeDone).toBe(false);

    // Release the in-flight request
    releaseRequest();
    const res = await inFlightPromise;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ done: true });

    await closePromise;
    expect(closeDone).toBe(true);
  });

  it("passes peer address to the handler and stage 5 still drops context.ip by default", async () => {
    let seenRemoteAddress: string | undefined;
    const published: OaeCloudEvent[] = [];
    const memorySink: Sink = {
      name: "mem",
      required: true,
      async publish(events) {
        published.push(...events);
      },
      close: () => Promise.resolve(),
    };
    const source: SourceConfig = {
      id: "web-main",
      writeKey: "wk_ip_test",
      allowedOrigins: [],
      unplannedMode: "allow",
      piiAction: "hash",
      keepIp: false,
      dlqOnReject: false,
    };
    const { handle } = createCollectorHandler({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [source],
      sinks: [memorySink],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
    });

    const adapter = createNodeHttpAdapter(async (req: CollectorRequest) => {
      seenRemoteAddress = req.remoteAddress;
      return handle(req);
    });

    const url = await adapter.listen();
    try {
      const res = await fetch(`${url}/v1/track`, {
        method: "POST",
        headers: {
          authorization: `Basic ${Buffer.from("wk_ip_test:", "utf8").toString("base64")}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          type: "track",
          userId: "u_1",
          event: "Order Completed",
          context: { ip: "203.0.113.42" },
          properties: { order_id: "o_1", revenue: 10, currency: "EUR" },
        }),
      });
      expect(res.status).toBe(200);
      expect(seenRemoteAddress).toBe("127.0.0.1");
      expect(published).toHaveLength(1);
      const data = published[0]?.data as { context?: Record<string, unknown> };
      expect(data.context?.ip).toBeUndefined();
    } finally {
      await adapter.close();
    }
  });
});
