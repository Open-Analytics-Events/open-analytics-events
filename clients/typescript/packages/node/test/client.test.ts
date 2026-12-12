// Step 3: the Node client against a local HTTP stub.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { OaeClient, type OaeClientOptions, type Report } from "../src/index.ts";
import { startStub } from "./stub.ts";

let stop: (() => Promise<void>) | undefined;
afterEach(() => stop?.());

async function setUp(
  answers: Parameters<typeof startStub>[0] = [],
  options: Partial<OaeClientOptions> = {},
) {
  const stub = await startStub(answers);
  stop = stub.stop;
  const reports: Report[] = [];
  const client = new OaeClient({
    url: `${stub.url}/`,
    writeKey: "test_key",
    onReport: (report) => reports.push(report),
    ...options,
  });
  return { client, reports, received: stub.received };
}

describe("the Node client", () => {
  it("sends a batch with Basic auth and names itself in the context", async () => {
    const { client, reports, received } = await setUp();
    client.track({ userId: "user-1", event: "Order Completed" });
    await client.close();
    expect(received).toHaveLength(1);
    const [request] = received;
    expect(request!.path).toBe("/v1/batch");
    expect(request!.headers.authorization).toBe(
      `Basic ${Buffer.from("test_key:").toString("base64")}`,
    );
    expect(request!.body.writeKey).toBeUndefined();
    expect(request!.body.batch[0]).toMatchObject({
      userId: "user-1",
      context: { library: { name: "@openanalyticsevents/node" } },
    });
    expect(request!.body.batch[0]).not.toHaveProperty("anonymousId");
    expect(reports.map((r) => r.code)).toEqual(["delivered"]);
  });

  it("refuses a call that names nobody, unless an anonymousId is configured", async () => {
    const server = await setUp();
    server.client.track({ event: "a" });
    await server.client.close();
    expect(server.reports.map((r) => r.code)).toEqual(["invalid"]);
    expect(server.received).toHaveLength(0);
    await stop!();

    const tool = await setUp([], { anonymousId: "device-1" });
    tool.client.track({ event: "a" });
    await tool.client.close();
    expect(tool.received[0]!.body.batch[0]).toMatchObject({ anonymousId: "device-1" });
  });

  it("retries a 503 with the same messageId", async () => {
    const { client, reports, received } = await setUp([
      { status: 503, headers: { "Retry-After": "0" } },
    ]);
    client.track({ userId: "user-1", event: "a" });
    await client.flush();
    expect(received).toHaveLength(2);
    expect(received[1]!.body).toEqual(received[0]!.body);
    expect(reports.map((r) => r.code)).toEqual(["delivered"]);
    await client.close();
  });

  it("does not follow a redirect, which could carry the write key elsewhere", async () => {
    const { client, reports, received } = await setUp([
      { status: 307, headers: { Location: "/elsewhere" } },
    ]);
    client.track({ userId: "user-1", event: "a" });
    await client.close();
    expect(received).toHaveLength(1);
    expect(reports).toMatchObject([{ code: "failed", detail: "HTTP 307" }]);
  });

  it("loses no queued event when the process ends on its own, and does not wait for the batch timer", async () => {
    const stub = await startStub();
    stop = stub.stop;
    const fixture = fileURLToPath(new URL("fixtures/exit.ts", import.meta.url));
    // flushIntervalMs is 60 s in the fixture: finishing within the timeout shows the exit did not wait for it.
    await promisify(execFile)(process.execPath, [fixture, stub.url], { timeout: 10_000 });
    expect(stub.received.flatMap((r) => r.body.batch.map((m) => m.event))).toEqual([
      "first",
      "last",
    ]);
  }, 15_000);
});
