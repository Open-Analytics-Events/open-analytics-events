import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canonicalizeIngest,
  correctTime,
  fromIngest,
  parseJsonLossless,
  stringifyJsonLossless,
  toIngest,
  type FromIngestOptions,
  type IngestMessage,
} from "../src/index.ts";

const OPTIONS: FromIngestOptions = {
  sourceId: "web-main",
  typePrefix: "com.example.oae",
  partitionSecret: "test-secret",
  receivedAt: "2026-12-10T11:14:04.500Z",
};

const track: IngestMessage = { type: "track", messageId: "m-1", userId: "u_1", event: "Page" };

describe("toIngest call type", () => {
  it.each(["identify", "page", "screen", "group", "alias"])(
    "reads a planned track event with the slug %s as track",
    (slug) => {
      const ce = fromIngest(track, { ...OPTIONS, planned: { slug, major: 1 } });
      expect(toIngest(ce).type).toBe("track");
    },
  );

  it("reads a core call whose type prefix ends in .track", () => {
    const ce = fromIngest(
      { type: "identify", messageId: "m-1", userId: "u_1" },
      { ...OPTIONS, typePrefix: "com.example.track" },
    );
    expect(toIngest(ce).type).toBe("identify");
  });
});

describe("data is carried as received", () => {
  it("keeps a key named __proto__ at every depth", () => {
    const body = `{"type":"track","messageId":"m-1","userId":"u_1","event":"x","__proto__":1,
      "properties":{"__proto__":{"a":1}},"context":{"__proto__":2}}`;
    const out = stringifyJsonLossless(
      fromIngest(parseJsonLossless(body) as IngestMessage, OPTIONS).data,
    );
    expect(out).toContain('"__proto__":1');
    expect(out).toContain('"properties":{"__proto__":{"a":1}}');
    expect(out).toContain('"context":{"__proto__":2}');
  });

  it("drops an originalTimestamp the client sent itself", () => {
    const message = { ...track, originalTimestamp: "2000-01-01T00:00:00.000Z" };
    const ce = fromIngest(message, OPTIONS);
    expect(ce.data).not.toHaveProperty("originalTimestamp");
    expect(toIngest(ce)).toEqual(canonicalizeIngest(message, OPTIONS));
    expect(toIngest(ce)).not.toHaveProperty("timestamp");

    const timestamp = "2026-12-10T11:14:03.000Z";
    expect(fromIngest({ ...message, timestamp }, OPTIONS).data.originalTimestamp).toBe(timestamp);
  });

  it("keeps a context that was sent empty", () => {
    expect(fromIngest({ ...track, context: {} }, OPTIONS).data.context).toEqual({});
  });
});

describe("trace context comes from one place", () => {
  it("does not attach the body's tracestate to the header's traceparent", () => {
    const header = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    const ce = fromIngest(
      {
        ...track,
        context: {
          traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
          tracestate: "vendor=body",
        },
      },
      { ...OPTIONS, headerTraceparent: header },
    );
    expect(ce.traceparent).toBe(header);
    expect(ce.tracestate).toBeUndefined();
  });
});

describe("time stays an RFC 3339 instant", () => {
  it("falls back to receivedAt when the correction leaves the years 0000-9999", () => {
    expect(correctTime(OPTIONS.receivedAt, "9999-01-01T00:00:00Z", "0001-01-01T00:00:00Z")).toBe(
      OPTIONS.receivedAt,
    );
  });
});

describe("the receiver TCK cases agree with the core", () => {
  const dir = new URL("../../../spec/tck/receiver/cases/", import.meta.url);

  it.each(readdirSync(dir))("%s", (file) => {
    const { request, expect: wanted } = parseJsonLossless(
      readFileSync(new URL(file, dir), "utf8"),
    ) as {
      request: { body: IngestMessage };
      expect: { events: { dataschema?: string; data: { receivedAt: string } }[] };
    };
    const [event] = wanted.events;
    const ce = fromIngest(request.body, {
      ...OPTIONS,
      receivedAt: event!.data.receivedAt,
      dataschema: event!.dataschema,
      planned: request.body.type === "track" ? { slug: "order_completed", major: 1 } : undefined,
    });
    expect(stringifyJsonLossless(sortKeys(ce))).toBe(stringifyJsonLossless(sortKeys(event)));
  });
});

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object" || "rawJSON" in value) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, sortKeys(v)]),
  );
}
