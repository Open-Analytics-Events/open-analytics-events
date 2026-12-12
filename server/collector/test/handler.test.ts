import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRegistry } from "@openanalyticsevents/server-registry";
import { createCollectorHandler } from "../src/handler.ts";
import type { CollectorLoggerStream, SourceConfig } from "../src/types.ts";
import { send } from "./helpers.ts";

const REGISTRY_DIR = resolve(import.meta.dirname, "../../../registry");
const TEST_WRITE_KEY = "wk_handler_test_key";

const TEST_SOURCE: SourceConfig = {
  id: "web-main",
  writeKey: TEST_WRITE_KEY,
  allowedOrigins: [],
  unplannedMode: "quarantine",
  piiAction: "hash",
  keepIp: false,
  dlqOnReject: false,
};

function basicAuth(writeKey: string): string {
  return `Basic ${Buffer.from(`${writeKey}:`, "utf8").toString("base64")}`;
}

describe("Contract and handler", () => {
  it("calls handle directly with no HTTP library imported", async () => {
    const { handle } = createCollectorHandler({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [TEST_SOURCE],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
    });

    const res = await handle({
      method: "POST",
      path: "/v1/track",
      headers: {
        authorization: basicAuth(TEST_WRITE_KEY),
        "content-type": "application/json",
      },
      body: Buffer.from(
        JSON.stringify({
          type: "track",
          userId: "u_1",
          event: "Order Completed",
          properties: { order_id: "o_1", revenue: 10, currency: "USD" },
        }),
        "utf8",
      ),
    });

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body.toString("utf8"))).toEqual({ success: true });
  });

  it("returns 404 not_found for unknown paths and 405 method_not_allowed with Allow for wrong methods", async () => {
    const { handle } = createCollectorHandler({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [TEST_SOURCE],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
    });

    const notFound = await send(handle, { method: "GET", url: "/does-not-exist" });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.headers["content-type"]).toContain("application/problem+json");
    expect(notFound.json().code).toBe("not_found");

    const notFoundV1 = await send(handle, { method: "POST", url: "/v1/unknown" });
    expect(notFoundV1.statusCode).toBe(404);
    expect(notFoundV1.json().code).toBe("not_found");

    const wrongHealth = await send(handle, { method: "POST", url: "/healthz" });
    expect(wrongHealth.statusCode).toBe(405);
    expect(wrongHealth.headers["content-type"]).toContain("application/problem+json");
    expect(wrongHealth.headers.allow).toBe("GET, HEAD");
    expect(wrongHealth.json().code).toBe("method_not_allowed");

    const wrongReady = await send(handle, { method: "DELETE", url: "/readyz" });
    expect(wrongReady.statusCode).toBe(405);
    expect(wrongReady.headers.allow).toBe("GET, HEAD");
    expect(wrongReady.json().code).toBe("method_not_allowed");

    const wrongTrack = await send(handle, { method: "GET", url: "/v1/track" });
    expect(wrongTrack.statusCode).toBe(405);
    expect(wrongTrack.headers.allow).toBe("POST, OPTIONS");
    expect(wrongTrack.json().code).toBe("method_not_allowed");
  });

  it("answers HEAD /healthz and HEAD /readyz like GET with an empty body", async () => {
    const { handle } = createCollectorHandler({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [TEST_SOURCE],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
    });

    const getHealth = await send(handle, { method: "GET", url: "/healthz" });
    const headHealth = await send(handle, { method: "HEAD", url: "/healthz" });
    expect(headHealth.statusCode).toBe(getHealth.statusCode);
    expect(headHealth.headers["content-type"]).toBe(getHealth.headers["content-type"]);
    expect(headHealth.rawBody.byteLength).toBe(0);

    const getReady = await send(handle, { method: "GET", url: "/readyz" });
    const headReady = await send(handle, { method: "HEAD", url: "/readyz" });
    expect(headReady.statusCode).toBe(getReady.statusCode);
    expect(headReady.headers["content-type"]).toBe(getReady.headers["content-type"]);
    expect(headReady.rawBody.byteLength).toBe(0);

    // Also when not ready (503)
    const { handle: unreadyHandle } = createCollectorHandler({
      registry: null,
      sources: [TEST_SOURCE],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
    });
    const headUnready = await send(unreadyHandle, { method: "HEAD", url: "/readyz" });
    expect(headUnready.statusCode).toBe(503);
    expect(headUnready.rawBody.byteLength).toBe(0);
  });

  it("omits query strings, data, identifiers, and write keys from logs", async () => {
    const lines: string[] = [];
    const stream: CollectorLoggerStream = {
      write(msg: string) {
        lines.push(msg);
      },
    };

    const { handle } = createCollectorHandler({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [TEST_SOURCE],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
      logger: { stream, level: "info" },
    });

    const secretQuery = "secret_query_token_42";
    await send(handle, {
      method: "POST",
      url: `/v1/track?token=${secretQuery}`,
      headers: {
        authorization: basicAuth(TEST_WRITE_KEY),
        "content-type": "application/json",
      },
      payload: JSON.stringify({
        type: "track",
        userId: "usr_secret_1",
        event: "Order Completed",
        properties: { order_id: "o_1", revenue: 10, currency: "USD" },
      }),
    });

    expect(lines.length).toBeGreaterThan(0);
    const joined = lines.join("\n");
    expect(joined).toContain('"/v1/track"');
    expect(joined).not.toContain(secretQuery);
    expect(joined).not.toContain(TEST_WRITE_KEY);
    expect(joined).not.toContain("usr_secret_1");
  });
});
