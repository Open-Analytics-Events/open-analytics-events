import { createServer } from "node:http";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { send } from "./helpers.ts";
import { loadRegistry } from "@openanalyticsevents/server-registry";
import { loadReceiverConfig, runReceiverMessageCases } from "@openanalyticsevents/testkit";
import { createCollectorApp, type SourceConfig } from "../src/index.ts";

const REGISTRY_DIR = resolve(import.meta.dirname, "../../../registry");
const TEST_WRITE_KEY = "tck_write_key";

function basicAuth(writeKey: string): string {
  return `Basic ${Buffer.from(`${writeKey}:`, "utf8").toString("base64")}`;
}

function makeSource(unplannedMode: SourceConfig["unplannedMode"]): SourceConfig {
  return {
    id: "web-main",
    writeKey: TEST_WRITE_KEY,
    allowedOrigins: [],
    unplannedMode,
    piiAction: "hash",
    keepIp: false,
    dlqOnReject: false,
  };
}

describe("Validate", () => {
  it("C6: planned event passes when valid, fails with right code for five invalid shapes, under each unplanned_mode", async () => {
    const registry = loadRegistry(REGISTRY_DIR);

    for (const mode of ["reject", "quarantine", "allow"] as const) {
      const app = createCollectorApp({
        registry,
        sources: [makeSource(mode)],
        partitionSecret: "test-secret",
        piiSecret: "test-pii-secret",
      });

      try {
        // Valid planned event (Order Completed v2.0.0)
        const okRes = await send(app, {
          method: "POST",
          url: "/v1/track",
          headers: {
            authorization: basicAuth(TEST_WRITE_KEY),
            "content-type": "application/json",
          },
          payload: JSON.stringify({
            type: "track",
            userId: "u_123",
            event: "Order Completed",
            properties: { order_id: "o_1", revenue: 42.5, currency: "EUR" },
          }),
        });
        expect(okRes.statusCode).toBe(200);

        // Five invalid shapes:
        // 1. Missing required property (order_id)
        const inv1 = await send(app, {
          method: "POST",
          url: "/v1/track",
          headers: { authorization: basicAuth(TEST_WRITE_KEY), "content-type": "application/json" },
          payload: JSON.stringify({
            type: "track",
            userId: "u_123",
            event: "Order Completed",
            properties: { revenue: 10, currency: "EUR" },
          }),
        });
        expect(inv1.statusCode).toBe(422);
        expect(inv1.headers["content-type"]).toContain("application/problem+json");
        expect(inv1.json().code).toBe("schema_violation");

        // 2. Wrong property type (revenue is string)
        const inv2 = await send(app, {
          method: "POST",
          url: "/v1/track",
          headers: { authorization: basicAuth(TEST_WRITE_KEY), "content-type": "application/json" },
          payload: JSON.stringify({
            type: "track",
            userId: "u_123",
            event: "Order Completed",
            properties: { order_id: "o_1", revenue: "not-a-number", currency: "EUR" },
          }),
        });
        expect(inv2.statusCode).toBe(422);
        expect(inv2.json().code).toBe("schema_violation");

        // 3. Constraint violation (negative revenue)
        const inv3 = await send(app, {
          method: "POST",
          url: "/v1/track",
          headers: { authorization: basicAuth(TEST_WRITE_KEY), "content-type": "application/json" },
          payload: JSON.stringify({
            type: "track",
            userId: "u_123",
            event: "Order Completed",
            properties: { order_id: "o_1", revenue: -5, currency: "EUR" },
          }),
        });
        expect(inv3.statusCode).toBe(422);
        expect(inv3.json().code).toBe("schema_violation");

        // 4. Body type mismatch
        const inv4 = await send(app, {
          method: "POST",
          url: "/v1/track",
          headers: { authorization: basicAuth(TEST_WRITE_KEY), "content-type": "application/json" },
          payload: JSON.stringify({
            type: "page",
            userId: "u_123",
            event: "Order Completed",
          }),
        });
        expect(inv4.statusCode).toBe(422);
        expect(inv4.json().code).toBe("type_mismatch");
        expect(inv4.json().errors[0].pointer).toBe("/type");

        // 5. Missing identity (invalid_shape)
        const inv5 = await send(app, {
          method: "POST",
          url: "/v1/track",
          headers: { authorization: basicAuth(TEST_WRITE_KEY), "content-type": "application/json" },
          payload: JSON.stringify({
            type: "track",
            event: "Order Completed",
            properties: { order_id: "o_1", revenue: 10, currency: "EUR" },
          }),
        });
        expect(inv5.statusCode).toBe(422);
        expect(inv5.json().code).toBe("invalid_shape");

        // Unplanned event behaviour under each mode
        const unplanned = await send(app, {
          method: "POST",
          url: "/v1/track",
          headers: { authorization: basicAuth(TEST_WRITE_KEY), "content-type": "application/json" },
          payload: JSON.stringify({
            type: "track",
            userId: "u_123",
            event: "Button Clicked",
            properties: { label: "buy" },
          }),
        });
        if (mode === "reject") {
          expect(unplanned.statusCode).toBe(422);
          expect(unplanned.json().code).toBe("unplanned_event");
        } else {
          expect(unplanned.statusCode).toBe(200);
        }
      } finally {
        await app.close();
      }
    }
  });

  it("C10 (validation): batch with valid and invalid items returns 200 with right rejected indexes", async () => {
    const app = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
      sources: [makeSource("reject")],
      partitionSecret: "test-secret",
      piiSecret: "test-pii-secret",
    });

    try {
      const res = await send(app, {
        method: "POST",
        url: "/v1/batch",
        headers: { authorization: basicAuth(TEST_WRITE_KEY), "content-type": "application/json" },
        payload: JSON.stringify({
          sentAt: "2026-12-11T12:00:00.000Z",
          context: { library: { name: "test", version: "1.0.0" } },
          batch: [
            // 0: valid identify
            { type: "identify", userId: "u_1" },
            // 1: invalid_shape (no identity)
            { type: "track", event: "Order Completed" },
            // 2: schema_violation (missing order_id)
            {
              type: "track",
              userId: "u_1",
              event: "Order Completed",
              properties: { revenue: 10, currency: "EUR" },
            },
            // 3: unplanned_event
            { type: "track", userId: "u_1", event: "Unknown Event" },
            // 4: valid planned track
            {
              type: "track",
              userId: "u_1",
              event: "Order Completed",
              properties: { order_id: "o_9", revenue: 42.5, currency: "EUR" },
            },
          ],
        }),
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        success: true,
        rejected: [
          { index: 1, code: "invalid_shape" },
          { index: 2, code: "schema_violation" },
          { index: 3, code: "unplanned_event" },
        ],
      });
    } finally {
      await app.close();
    }
  });

  it("collector passes every message TCK case through the runner, and an accept-all receiver fails", async () => {
    const config = loadReceiverConfig();
    const app = createCollectorApp({
      registry: loadRegistry(REGISTRY_DIR),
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
      partitionSecret: config.partitionSecret,
      piiSecret: "test-pii-secret",
    });

    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    try {
      const report = await runReceiverMessageCases({ receiverUrl: address, config });
      const failures = report.results.filter((r) => !r.passed);
      expect(failures).toEqual([]);
      expect(report.passed).toBe(true);
    } finally {
      await app.close();
    }

    // A receiver that accepts everything must fail the message cases
    const acceptAll = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: true }));
    });
    await new Promise<void>((resolveListen) => acceptAll.listen(0, "127.0.0.1", resolveListen));
    const addr = acceptAll.address();
    if (!addr || typeof addr === "string") throw new Error("expected tcp address");
    try {
      const badReport = await runReceiverMessageCases({
        receiverUrl: `http://127.0.0.1:${addr.port}`,
        config,
      });
      expect(badReport.passed).toBe(false);
    } finally {
      await new Promise<void>((resolveClose) => acceptAll.close(() => resolveClose()));
    }
  });
});
