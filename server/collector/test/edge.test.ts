import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { send } from "./helpers.ts";
import { loadRegistry } from "@openanalyticsevents/server-registry";
import {
  createCollectorApp,
  parseSources,
  type CollectorLoggerStream,
  type Sink,
  type SourceConfig,
} from "../src/index.ts";

const REGISTRY_DIR = resolve(import.meta.dirname, "../../../registry");
const TEST_WRITE_KEY = "wk_secret_test_key_987654321";

const TEST_SOURCE: SourceConfig = {
  id: "web-main",
  writeKey: TEST_WRITE_KEY,
  allowedOrigins: ["https://www.example.com"],
  unplannedMode: "quarantine",
  piiAction: "hash",
  keepIp: false,
  dlqOnReject: false,
};

function basicAuth(writeKey: string): string {
  return `Basic ${Buffer.from(`${writeKey}:`, "utf8").toString("base64")}`;
}

function makeRegistry() {
  return loadRegistry(REGISTRY_DIR);
}

describe("Edge: limits, authentication and origin", () => {
  it("C8: 32 KB + 1 byte returns 413; 32 KB is accepted; text/plain body is accepted", async () => {
    const app = createCollectorApp({
      registry: makeRegistry(),
      sources: [TEST_SOURCE],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
    });

    try {
      // Exact 32 KB (32768 bytes)
      const prefix = '{"type":"track","userId":"u_1","event":"Big","properties":{"pad":"';
      const suffix = '"}}';
      const exactPad = "a".repeat(32_768 - Buffer.byteLength(prefix + suffix, "utf8"));
      const exactBody = prefix + exactPad + suffix;
      expect(Buffer.byteLength(exactBody, "utf8")).toBe(32_768);

      const okRes = await send(app, {
        method: "POST",
        url: "/v1/track",
        headers: {
          authorization: basicAuth(TEST_WRITE_KEY),
          "content-type": "application/json",
        },
        payload: exactBody,
      });
      expect(okRes.statusCode).toBe(200);

      // 32 KB + 1 byte -> 413
      const overBody = `${prefix}${exactPad}b${suffix}`;
      expect(Buffer.byteLength(overBody, "utf8")).toBe(32_769);
      const tooLargeRes = await send(app, {
        method: "POST",
        url: "/v1/track",
        headers: {
          authorization: basicAuth(TEST_WRITE_KEY),
          "content-type": "application/json",
        },
        payload: overBody,
      });
      expect(tooLargeRes.statusCode).toBe(413);

      // text/plain body is accepted (e.g. navigator.sendBeacon)
      const textPlainRes = await send(app, {
        method: "POST",
        url: "/v1/track",
        headers: {
          "content-type": "text/plain; charset=utf-8",
        },
        payload: JSON.stringify({
          writeKey: TEST_WRITE_KEY,
          type: "track",
          userId: "u_1",
          event: "Beacon Sent",
        }),
      });
      expect(textPlainRes.statusCode).toBe(200);

      // Malformed JSON -> 400
      const badJsonRes = await send(app, {
        method: "POST",
        url: "/v1/track",
        headers: {
          authorization: basicAuth(TEST_WRITE_KEY),
          "content-type": "application/json",
        },
        payload: "{not json",
      });
      expect(badJsonRes.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it("C9: unknown key returns 401; disallowed Origin returns 403; preflight succeeds and exposes Retry-After", async () => {
    const app = createCollectorApp({
      registry: makeRegistry(),
      sources: [TEST_SOURCE],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
    });

    try {
      // Unknown key -> 401
      const badKey = await send(app, {
        method: "POST",
        url: "/v1/track",
        headers: {
          authorization: basicAuth("wk_unknown"),
          "content-type": "application/json",
        },
        payload: JSON.stringify({ type: "track", userId: "u_1", event: "Test" }),
      });
      expect(badKey.statusCode).toBe(401);

      // Missing key -> 401
      const noKey = await send(app, {
        method: "POST",
        url: "/v1/track",
        headers: { "content-type": "application/json" },
        payload: JSON.stringify({ type: "track", userId: "u_1", event: "Test" }),
      });
      expect(noKey.statusCode).toBe(401);

      // Disallowed Origin -> 403
      const badOrigin = await send(app, {
        method: "POST",
        url: "/v1/track",
        headers: {
          authorization: basicAuth(TEST_WRITE_KEY),
          "content-type": "application/json",
          origin: "https://evil.example.net",
        },
        payload: JSON.stringify({ type: "track", userId: "u_1", event: "Test" }),
      });
      expect(badOrigin.statusCode).toBe(403);

      // Allowed Origin -> 200 with CORS headers exposing Retry-After
      const goodOrigin = await send(app, {
        method: "POST",
        url: "/v1/track",
        headers: {
          authorization: basicAuth(TEST_WRITE_KEY),
          "content-type": "application/json",
          origin: "https://www.example.com",
        },
        payload: JSON.stringify({ type: "track", userId: "u_1", event: "Test" }),
      });
      expect(goodOrigin.statusCode).toBe(200);
      expect(goodOrigin.headers["access-control-allow-origin"]).toBe("https://www.example.com");
      expect(goodOrigin.headers["access-control-expose-headers"]).toBe("Retry-After");

      // Preflight succeeds for allowed origin
      const preflightOk = await send(app, {
        method: "OPTIONS",
        url: "/v1/track",
        headers: { origin: "https://www.example.com" },
      });
      expect(preflightOk.statusCode).toBe(204);
      expect(preflightOk.headers["access-control-allow-origin"]).toBe("https://www.example.com");
      expect(preflightOk.headers["access-control-expose-headers"]).toBe("Retry-After");

      // Preflight fails for disallowed origin
      const preflightBad = await send(app, {
        method: "OPTIONS",
        url: "/v1/track",
        headers: { origin: "https://evil.example.net" },
      });
      expect(preflightBad.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it("/readyz fails while a required sink cannot be reached and succeeds once reachable", async () => {
    let sinkReachable = false;
    let checkCount = 0;
    const requiredSink: Sink = {
      name: "primary-http",
      required: true,
      publish() {
        return Promise.resolve();
      },
      async checkReady() {
        checkCount++;
        if (!sinkReachable) throw new Error("connection refused");
      },
      close() {
        return Promise.resolve();
      },
    };
    const optionalSink: Sink = {
      name: "optional-debug",
      required: false,
      publish() {
        return Promise.resolve();
      },
      async checkReady() {
        throw new Error("always down");
      },
      close() {
        return Promise.resolve();
      },
    };

    let fakeNow = Date.parse("2026-12-11T12:00:00.000Z");
    const app = createCollectorApp({
      registry: makeRegistry(),
      sources: [TEST_SOURCE],
      sinks: [requiredSink, optionalSink],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
      readinessCacheMs: 5_000,
      now: () => new Date(fakeNow),
    });

    try {
      const health = await send(app, { method: "GET", url: "/healthz" });
      expect(health.statusCode).toBe(200);

      // Required sink unreachable -> 503
      const notReady = await send(app, { method: "GET", url: "/readyz" });
      expect(notReady.statusCode).toBe(503);
      expect(checkCount).toBe(1);

      // Cached within readinessCacheMs
      const cached = await send(app, { method: "GET", url: "/readyz" });
      expect(cached.statusCode).toBe(503);
      expect(checkCount).toBe(1);

      // Advance clock past cache, sink becomes reachable -> 200 (optional sink failure ignored)
      sinkReachable = true;
      fakeNow += 6_000;
      const ready = await send(app, { method: "GET", url: "/readyz" });
      expect(ready.statusCode).toBe(200);
      expect(checkCount).toBe(2);
    } finally {
      await app.close();
    }
  });

  it("captured logs hold no data, identifier, or write key", async () => {
    const lines: string[] = [];
    const stream: CollectorLoggerStream = {
      write(msg: string) {
        lines.push(msg);
      },
    };

    const app = createCollectorApp({
      registry: makeRegistry(),
      sources: [TEST_SOURCE],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
      logger: { stream, level: "info" },
    });

    const sensitiveUserId = "usr_sensitive_998877";
    const sensitiveAnonId = "anon_sensitive_665544";
    const sensitiveGroupId = "grp_sensitive_332211";
    const sensitiveProp = "super_secret_payload_value_xyz";

    try {
      // Request with Basic auth
      await send(app, {
        method: "POST",
        url: "/v1/track",
        headers: {
          authorization: basicAuth(TEST_WRITE_KEY),
          "content-type": "application/json",
        },
        payload: JSON.stringify({
          type: "track",
          userId: sensitiveUserId,
          anonymousId: sensitiveAnonId,
          event: "Order Completed",
          properties: { secret: sensitiveProp },
        }),
      });

      // Request with body writeKey fallback
      await send(app, {
        method: "POST",
        url: "/v1/group",
        headers: { "content-type": "text/plain" },
        payload: JSON.stringify({
          writeKey: TEST_WRITE_KEY,
          type: "group",
          userId: sensitiveUserId,
          groupId: sensitiveGroupId,
          traits: { secret: sensitiveProp },
        }),
      });

      expect(lines.length).toBeGreaterThan(0);
      const joined = lines.join("\n");
      expect(joined).not.toContain(TEST_WRITE_KEY);
      expect(joined).not.toContain(Buffer.from(`${TEST_WRITE_KEY}:`, "utf8").toString("base64"));
      expect(joined).not.toContain(sensitiveUserId);
      expect(joined).not.toContain(sensitiveAnonId);
      expect(joined).not.toContain(sensitiveGroupId);
      expect(joined).not.toContain(sensitiveProp);
    } finally {
      await app.close();
    }
  });

  it("parses sources.yaml with top-level sinks and per-source sink subsets", () => {
    const yaml = `
sinks:
  - name: main-ndjson
    type: ndjson
    required: true
    options:
      path: ./events.ndjson
  - name: quarantine-dlq
    type: ndjson
    required: false
    dead_letter: true
    options:
      path: ./dlq.ndjson
sources:
  - id: web-main
    write_key_env: OAE_KEY_WEB_MAIN
    allowed_origins: ["https://www.example.com"]
    unplanned_mode: quarantine
    sinks: ["main-ndjson", "quarantine-dlq"]
`;
    const doc = parseSources(yaml, { OAE_KEY_WEB_MAIN: "wk_123" });
    expect(doc.sinks).toHaveLength(2);
    expect(doc.sinks[1]?.deadLetter).toBe(true);
    expect(doc.sources).toHaveLength(1);
    expect(doc.sources[0]?.writeKey).toBe("wk_123");
    expect(doc.sources[0]?.sinks).toEqual(["main-ndjson", "quarantine-dlq"]);
  });
});
