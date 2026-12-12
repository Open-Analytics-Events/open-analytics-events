import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { JsonObject } from "@openanalyticsevents/spec";
import {
  loadReceiverCases,
  loadReceiverConfig,
  parseExact,
  runReceiverCase,
  runReceiverTck,
  startSinkServer,
  type SinkServer,
} from "../src/index.ts";

interface FakeReceiver {
  url: string;
  close(): Promise<void>;
}

/** Minimal black-box fake receiver for testing the receiver TCK runner itself. */
async function startFakeReceiver(
  sinkUrl: string,
  mutate?: (event: JsonObject) => void,
  delivery: { contentType?: string; parse?: typeof parseExact } = {},
): Promise<FakeReceiver> {
  const { contentType = "application/cloudevents+json", parse = parseExact } = delivery;
  const config = loadReceiverConfig();
  const expectedAuth = `Basic ${Buffer.from(`${config.writeKey}:`).toString("base64")}`;

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      void (async () => {
        if (req.headers.authorization !== expectedAuth) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        const receivedAtMs = Date.now();
        const receivedAt = new Date(receivedAtMs).toISOString();
        const body = parse(Buffer.concat(chunks).toString("utf8")) as JsonObject;

        const origTs = typeof body.timestamp === "string" ? Date.parse(body.timestamp) : undefined;
        const sentAt = typeof body.sentAt === "string" ? Date.parse(body.sentAt) : undefined;
        let timeMs = receivedAtMs;
        if (origTs !== undefined && sentAt !== undefined) {
          timeMs = Math.min(receivedAtMs, receivedAtMs - (sentAt - origTs));
        }

        const identity = String(body.userId ?? body.anonymousId ?? "");
        const partitionkey = createHmac("sha256", config.partitionSecret)
          .update(identity)
          .digest("hex")
          .slice(0, 32);

        const callType = String(body.type);
        const context = (body.context ?? {}) as JsonObject;
        const data: JsonObject = {};
        for (const [k, v] of Object.entries(body)) {
          if (k === "messageId" || k === "type" || k === "timestamp" || k === "writeKey") continue;
          data[k] = v;
        }
        if (body.timestamp !== undefined) {
          data.originalTimestamp = body.timestamp;
        }
        data.receivedAt = receivedAt;

        const isTrack = callType === "track";
        const event: JsonObject = {
          specversion: "1.0",
          id: String(body.messageId),
          source: `urn:oae:${config.sourceId}`,
          type: isTrack
            ? `${config.typePrefix}.track.order_completed.v1`
            : `${config.typePrefix}.${callType}.v1`,
          time: new Date(timeMs).toISOString(),
          datacontenttype: "application/json",
          dataschema: isTrack
            ? `${config.schemaBaseUri}/events/track/order_completed/1.0.0.json`
            : `${config.schemaBaseUri}/core/${callType}/1.0.0.json`,
          partitionkey,
          ...(isTrack ? { eventname: String(body.event) } : {}),
          ...(typeof context.sessionId === "string" ? { sessionid: context.sessionId } : {}),
          data,
        };

        mutate?.(event);

        await fetch(sinkUrl, {
          method: "POST",
          headers: { "Content-Type": contentType },
          body: JSON.stringify(event),
        });

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true }));
      })();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Fake receiver did not bind");

  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

describe("receiver TCK runner", () => {
  const closers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (closers.length > 0) {
      await closers.pop()!();
    }
  });

  async function setup(
    mutate?: (event: JsonObject) => void,
    delivery?: Parameters<typeof startFakeReceiver>[2],
  ): Promise<{
    sink: SinkServer;
    receiver: FakeReceiver;
  }> {
    const sink = await startSinkServer();
    closers.push(() => sink.close());
    const receiver = await startFakeReceiver(sink.url, mutate, delivery);
    closers.push(() => receiver.close());
    return { sink, receiver };
  }

  it("passes a conforming fake receiver over HTTP alone", async () => {
    const { sink, receiver } = await setup();
    const report = await runReceiverTck({ receiverUrl: receiver.url, sink });
    expect(report.tckVersion).toBe("1.3.1");
    expect(report.passed, JSON.stringify(report.results)).toBe(true);
    expect(report.results.map((r) => r.id)).toContain("receiver-track-order-completed");
  });

  it("fails and names the differing attribute when the receiver changes one attribute", async () => {
    const { sink, receiver } = await setup((event) => {
      event.source = "urn:oae:wrong-source";
    });
    const report = await runReceiverTck({ receiverUrl: receiver.url, sink });
    expect(report.passed).toBe(false);
    const result = report.results.find((r) => r.id === "receiver-track-order-completed")!;
    expect(result.passed).toBe(false);
    expect(result.diffs.some((d) => d.includes("event[0].source"))).toBe(true);
  });

  it("fails and names event[0].time when the time correction offset is wrong", async () => {
    const { sink, receiver } = await setup((event) => {
      event.time = (event.data as JsonObject).receivedAt!;
    });
    const report = await runReceiverTck({ receiverUrl: receiver.url, sink });
    expect(report.passed).toBe(false);
    const result = report.results.find((r) => r.id === "receiver-track-order-completed")!;
    expect(result.passed).toBe(false);
    expect(result.diffs.some((d) => d.includes("event[0].time"))).toBe(true);
  });

  it("fails a receiver that rounds a number, and names the property", async () => {
    const { sink, receiver } = await setup(undefined, { parse: (text) => JSON.parse(text) });
    const report = await runReceiverTck({ receiverUrl: receiver.url, sink });
    const result = report.results.find((r) => r.id === "receiver-track-exact-numbers")!;
    expect(result.diffs.map((d) => d.split(":")[0])).toEqual([
      "event[0].data.properties.balance",
      "event[0].data.properties.ledger_id",
      "event[0].data.properties.rate",
    ]);
  });

  it("fails a delivery that is not in structured or binary mode, and says why", async () => {
    const { sink, receiver } = await setup(undefined, { contentType: "application/json" });
    const report = await runReceiverTck({ receiverUrl: receiver.url, sink });
    expect(report.passed).toBe(false);
    expect(report.results[0]!.diffs).toContain(
      "sink: content type application/json is not structured or binary mode",
    );
  });

  it("reports an unreachable receiver as failed cases, not as a crash", async () => {
    const { sink, receiver } = await setup();
    await closers.pop()!();
    const report = await runReceiverTck({ receiverUrl: receiver.url, sink });
    expect(report.passed).toBe(false);
    for (const result of report.results) expect(result.diffs[0]).toMatch(/^request: no response/);
  });

  it("gives up on a receiver that does not answer", async () => {
    const { sink } = await setup();
    const silent = createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    closers.push(
      () =>
        new Promise<void>((resolve) => {
          silent.close(() => resolve());
          silent.closeAllConnections();
        }),
    );
    const { port } = silent.address() as { port: number };
    const [first] = loadReceiverCases();
    const url = `http://127.0.0.1:${port}`;
    const result = await runReceiverCase(url, sink, first!, loadReceiverConfig(), 100);
    expect(result.diffs[0]).toMatch(/^request: no response/);
  });

  it("does not pass a run without cases", async () => {
    const { sink, receiver } = await setup();
    const report = await runReceiverTck({ receiverUrl: receiver.url, sink, profiles: ["privacy"] });
    expect(report).toMatchObject({ passed: false, results: [] });
  });
});
