// Step 2: the delivery rules, judged by the TCK's client cases.
import { describe, expect, it } from "vitest";
import {
  Client,
  HttpJsonTransport,
  type HttpRequest,
  type Report,
  type Transport,
} from "../src/index.ts";
import { clientCases, runCase } from "./kit.ts";

describe("TCK client cases", () => {
  for (const c of clientCases()) {
    it(c.id, async () => {
      const outcome = await runCase(c);
      expect(outcome.reports).toEqual(c.expect.reports);
      expect(outcome.requests).toMatchObject(c.expect.requests);
      expect(outcome.requests).toHaveLength(c.expect.requests.length);
      expect(outcome.closed).not.toBe(false);
    });
  }
});

describe("delivery", () => {
  const writeKey = "test_key";
  const identity = () => ({ anonymousId: "visitor-1" });

  function client(statuses: number[], headers: Record<string, string> = {}) {
    const sent: HttpRequest[] = [];
    const reports: Report[] = [];
    const delays: number[] = [];
    const http = async (request: HttpRequest) => {
      sent.push(request);
      return { status: statuses.shift() ?? 200, headers };
    };
    const instance = new Client({
      transport: new HttpJsonTransport({ writeKey }, http),
      sources: {
        clock: () => Date.UTC(2026, 11, 11),
        schedule: (delayMs, task) => {
          delays.push(delayMs);
          const handle = setImmediate(task);
          return () => clearImmediate(handle);
        },
      },
      identity,
      onReport: (report) => reports.push(report),
    });
    return { instance, sent, reports, delays };
  }

  it("retries with the same messageId and the same body", async () => {
    const { instance, sent, reports } = client([500, 200]);
    instance.track({ event: "a" });
    await instance.flush();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body).toBe(sent[0]!.body);
    expect(reports.map((r) => r.code)).toEqual(["delivered"]);
  });

  it("waits until the HTTP-date of Retry-After", async () => {
    const { instance, delays } = client([503, 200], {
      "retry-after": "Fri, 11 Dec 2026 00:00:07 GMT",
    });
    instance.track({ event: "a" });
    await instance.flush();
    expect(delays).toContain(7000);
  });

  it("goes on when the application's callback or provider throws", async () => {
    const sent: HttpRequest[] = [];
    const instance = new Client({
      transport: new HttpJsonTransport({ writeKey }, async (request) => {
        sent.push(request);
        return { status: 200 };
      }),
      identity,
      context: () => {
        throw new Error("provider");
      },
      onReport: () => {
        throw new Error("callback");
      },
    });
    instance.track({ event: "a" });
    await instance.close();
    expect(sent).toHaveLength(1);
  });

  it("takes another binding through the Transport interface", async () => {
    const payloads: string[] = [];
    const transport: Transport<string> = {
      sizeOf: () => 1,
      encode: (messages) => ({ payload: messages.map((m) => m.type).join(), bytes: 1 }),
      send: async (payload) => {
        payloads.push(payload);
        return { kind: "accepted" };
      },
    };
    const instance = new Client({ transport, identity });
    instance.page();
    instance.screen();
    await instance.close();
    expect(payloads).toEqual(["page,screen"]);
  });
});
