import { ingestSchemas, Validator } from "@openanalyticsevents/spec";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  canonicalizeIngest,
  correctTime,
  fromIngest,
  parseJsonLossless,
  partitionKey,
  stringifyJsonLossless,
  toIngest,
  toValidationView,
  type CoreCallType,
  type FromIngestOptions,
  type IngestMessage,
} from "../src/index.ts";

const BASE_OPTIONS: FromIngestOptions = {
  sourceId: "web-main",
  typePrefix: "com.example.oae",
  partitionSecret: "test-secret",
  receivedAt: "2026-12-10T11:14:04.500Z",
};

describe("C1: golden mapping for all six calls and batch", () => {
  it("C1 track (planned normative example)", () => {
    const msg: IngestMessage = {
      type: "track",
      messageId: "msg-1c0f9a4e",
      timestamp: "2026-12-10T11:14:03.120Z",
      sentAt: "2026-12-10T11:14:04.002Z",
      anonymousId: "a1b2c3",
      userId: "u_123",
      event: "Order Completed",
      properties: { order_id: "o_9", revenue: 42.5, currency: "EUR" },
      context: {
        sessionId: "s_77f",
        page: { path: "/checkout" },
        library: { name: "web-sdk", version: "1.0.0" },
      },
    };

    const ce = fromIngest(msg, {
      ...BASE_OPTIONS,
      planned: { slug: "order_completed", major: 1 },
      dataschema: "https://schemas.example.com/oae/events/track/order_completed/1.0.0.json",
    });

    expect(ce).toEqual({
      specversion: "1.0",
      id: "msg-1c0f9a4e",
      source: "urn:oae:web-main",
      type: "com.example.oae.track.order_completed.v1",
      time: "2026-12-10T11:14:03.618Z",
      datacontenttype: "application/json",
      dataschema: "https://schemas.example.com/oae/events/track/order_completed/1.0.0.json",
      partitionkey: "a6319edbbb86b02398de90a380895564",
      eventname: "Order Completed",
      sessionid: "s_77f",
      data: {
        userId: "u_123",
        anonymousId: "a1b2c3",
        event: "Order Completed",
        properties: { order_id: "o_9", revenue: 42.5, currency: "EUR" },
        originalTimestamp: "2026-12-10T11:14:03.120Z",
        sentAt: "2026-12-10T11:14:04.002Z",
        receivedAt: "2026-12-10T11:14:04.500Z",
        context: {
          sessionId: "s_77f",
          page: { path: "/checkout" },
          library: { name: "web-sdk", version: "1.0.0" },
        },
      },
    });
  });

  it("C1 track (unplanned omits dataschema)", () => {
    const ce = fromIngest(
      {
        type: "track",
        messageId: "msg-unplanned",
        anonymousId: "a1b2c3",
        event: "Custom Click",
        properties: { button: "hero" },
      },
      {
        ...BASE_OPTIONS,
        dataschema: "https://schemas.example.com/should-be-omitted.json",
      },
    );
    expect(ce.type).toBe("com.example.oae.track.unplanned.v1");
    expect(ce.dataschema).toBeUndefined();
    expect(ce.eventname).toBe("Custom Click");
    expect(ce.partitionkey).toBe(partitionKey("test-secret", { anonymousId: "a1b2c3" }));
  });

  it("C1 identify", () => {
    const ce = fromIngest(
      {
        type: "identify",
        messageId: "msg-identify-1",
        timestamp: "2026-12-10T11:14:03.000Z",
        sentAt: "2026-12-10T11:14:04.000Z",
        userId: "u_123",
        traits: { plan: "pro" },
        writeKey: "should-be-stripped",
      },
      {
        ...BASE_OPTIONS,
        dataschema: "https://schemas.example.com/oae/core/identify/1.0.0.json",
      },
    );
    expect(ce.type).toBe("com.example.oae.identify.v1");
    expect(ce.eventname).toBeUndefined();
    expect(ce.time).toBe("2026-12-10T11:14:03.500Z");
    expect(ce.data).toEqual({
      userId: "u_123",
      traits: { plan: "pro" },
      originalTimestamp: "2026-12-10T11:14:03.000Z",
      sentAt: "2026-12-10T11:14:04.000Z",
      receivedAt: "2026-12-10T11:14:04.500Z",
    });
  });

  it("C1 page", () => {
    const ce = fromIngest(
      {
        type: "page",
        messageId: "msg-page-1",
        anonymousId: "a1b2c3",
        category: "Docs",
        name: "Quickstart",
        properties: { path: "/docs/quickstart" },
      },
      {
        ...BASE_OPTIONS,
        dataschema: "https://schemas.example.com/oae/core/page/1.0.0.json",
      },
    );
    expect(ce.type).toBe("com.example.oae.page.v1");
    expect(ce.eventname).toBeUndefined();
    expect(ce.data.category).toBe("Docs");
    expect(ce.data.name).toBe("Quickstart");
  });

  it("C1 screen", () => {
    const ce = fromIngest(
      {
        type: "screen",
        messageId: "msg-screen-1",
        userId: "u_123",
        name: "Checkout",
        properties: { step: 2 },
      },
      {
        ...BASE_OPTIONS,
        dataschema: "https://schemas.example.com/oae/core/screen/1.0.0.json",
      },
    );
    expect(ce.type).toBe("com.example.oae.screen.v1");
    expect(ce.data.name).toBe("Checkout");
  });

  it("C1 group", () => {
    const ce = fromIngest(
      {
        type: "group",
        messageId: "msg-group-1",
        userId: "u_123",
        groupId: "org_42",
        traits: { name: "Acme" },
      },
      {
        ...BASE_OPTIONS,
        dataschema: "https://schemas.example.com/oae/core/group/1.0.0.json",
      },
    );
    expect(ce.type).toBe("com.example.oae.group.v1");
    expect(ce.data.groupId).toBe("org_42");
    expect(ce.data.traits).toEqual({ name: "Acme" });
  });

  it("C1 alias", () => {
    const ce = fromIngest(
      {
        type: "alias",
        messageId: "msg-alias-1",
        userId: "u_123",
        previousId: "a1b2c3",
      },
      {
        ...BASE_OPTIONS,
        dataschema: "https://schemas.example.com/oae/core/alias/1.0.0.json",
      },
    );
    expect(ce.type).toBe("com.example.oae.alias.v1");
    expect(ce.data.userId).toBe("u_123");
    expect(ce.data.previousId).toBe("a1b2c3");
  });

  it("C1 batch of calls maps each item independently and hoists trace context", () => {
    const traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    const batch: IngestMessage[] = [
      {
        type: "identify",
        userId: "u_123",
        context: { ip: "198.51.100.1", traceparent, tracestate: "vendor=1" },
      },
      {
        type: "track",
        messageId: "msg-batch-2",
        userId: "u_123",
        event: "Order Completed",
        context: { ip: "198.51.100.1", sessionId: "s_9" },
      },
    ];

    const events = batch.map((m, idx) =>
      fromIngest(m, {
        ...BASE_OPTIONS,
        generateId: () => `gen-${idx}`,
        planned: m.type === "track" ? { slug: "order_completed", major: 1 } : undefined,
      }),
    );

    expect(events[0]?.id).toBe("gen-0");
    expect(events[0]?.traceparent).toBe(traceparent);
    expect(events[0]?.tracestate).toBe("vendor=1");
    expect(events[0]?.data.context).toBeUndefined();

    expect(events[1]?.id).toBe("msg-batch-2");
    expect(events[1]?.sessionid).toBe("s_9");
    expect(events[1]?.data.context).toEqual({ sessionId: "s_9" });
  });
});

describe("C4: time correction", () => {
  const receivedAt = "2026-12-10T11:14:04.500Z";

  it.each([
    {
      name: "all fields present (normal latency)",
      sentAt: "2026-12-10T11:14:04.002Z",
      originalTimestamp: "2026-12-10T11:14:03.120Z",
      expected: "2026-12-10T11:14:03.618Z",
    },
    {
      name: "sentAt missing -> receivedAt",
      sentAt: undefined,
      originalTimestamp: "2026-12-10T11:14:03.120Z",
      expected: receivedAt,
    },
    {
      name: "timestamp missing -> receivedAt",
      sentAt: "2026-12-10T11:14:04.002Z",
      originalTimestamp: undefined,
      expected: receivedAt,
    },
    {
      name: "sentAt earlier than timestamp -> capped at receivedAt",
      sentAt: "2026-12-10T11:14:02.000Z",
      originalTimestamp: "2026-12-10T11:14:05.000Z",
      expected: receivedAt,
    },
    {
      name: "sentAt equals timestamp -> receivedAt",
      sentAt: "2026-12-10T11:14:03.000Z",
      originalTimestamp: "2026-12-10T11:14:03.000Z",
      expected: receivedAt,
    },
  ])("C4: $name", ({ sentAt, originalTimestamp, expected }) => {
    expect(correctTime(receivedAt, sentAt, originalTimestamp)).toBe(expected);
  });
});

const safeKeyArb = fc.stringMatching(/^[a-z][a-z0-9_]{0,12}$/);
const jsonPrimitiveArb = fc.oneof(
  fc.string({ maxLength: 32 }),
  fc.integer({ min: -1_000_000, max: 1_000_000 }),
  fc.boolean(),
  fc.constant(null),
);
const flatRecordArb = fc.dictionary(safeKeyArb, jsonPrimitiveArb, { maxKeys: 5 });

const isoTimestampArb = fc
  .integer({
    min: Date.parse("2020-01-01T00:00:00.000Z"),
    max: Date.parse("2030-01-01T00:00:00.000Z"),
  })
  .map((ms) => new Date(ms).toISOString());

const validMessageArb: fc.Arbitrary<IngestMessage> = fc
  .record({
    type: fc.constantFrom<CoreCallType>("identify", "track", "page", "screen", "group", "alias"),
    messageId: fc.option(fc.stringMatching(/^msg-[a-z0-9]{4,12}$/), { nil: undefined }),
    timestamp: fc.option(isoTimestampArb, { nil: undefined }),
    sentAt: fc.option(isoTimestampArb, { nil: undefined }),
    writeKey: fc.option(fc.string({ minLength: 4, maxLength: 16 }), { nil: undefined }),
    userId: fc.option(fc.stringMatching(/^usr-[a-z0-9]{4,16}$/), { nil: undefined }),
    anonymousId: fc.option(fc.stringMatching(/^anon-[a-z0-9]{4,16}$/), { nil: undefined }),
    groupId: fc.stringMatching(/^grp-[a-z0-9]{4,16}$/),
    previousId: fc.stringMatching(/^prev-[a-z0-9]{4,16}$/),
    event: fc.constantFrom("Order Completed", "Signed Up!", "2FA Enabled", "Café Opened"),
    name: fc.option(fc.string({ minLength: 1, maxLength: 24 }), { nil: undefined }),
    category: fc.option(fc.string({ minLength: 1, maxLength: 24 }), { nil: undefined }),
    properties: fc.option(flatRecordArb, { nil: undefined }),
    traits: fc.option(flatRecordArb, { nil: undefined }),
    sessionId: fc.option(fc.stringMatching(/^sess-[a-z0-9]{4,12}$/), { nil: undefined }),
    ip: fc.option(fc.constant("203.0.113.42"), { nil: undefined }),
    traceparent: fc.option(fc.constant("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"), {
      nil: undefined,
    }),
    tracestate: fc.option(fc.constant("oae=1"), { nil: undefined }),
    integrations: fc.option(fc.dictionary(safeKeyArb, fc.boolean(), { maxKeys: 3 }), {
      nil: undefined,
    }),
  })
  .map((r) => {
    const userId = r.userId ?? (r.anonymousId === undefined ? "usr-fallback1" : undefined);
    const ctx: Record<string, unknown> = {};
    if (r.sessionId !== undefined) ctx.sessionId = r.sessionId;
    if (r.ip !== undefined) ctx.ip = r.ip;
    if (r.traceparent !== undefined) ctx.traceparent = r.traceparent;
    if (r.tracestate !== undefined) ctx.tracestate = r.tracestate;

    const msg: Record<string, unknown> = { type: r.type };
    if (r.messageId !== undefined) msg.messageId = r.messageId;
    if (r.timestamp !== undefined) msg.timestamp = r.timestamp;
    if (r.sentAt !== undefined) msg.sentAt = r.sentAt;
    if (r.writeKey !== undefined) msg.writeKey = r.writeKey;
    if (userId !== undefined) msg.userId = userId;
    if (r.anonymousId !== undefined) msg.anonymousId = r.anonymousId;
    if (r.type === "track") {
      msg.event = r.event;
      if (r.properties !== undefined) msg.properties = r.properties;
    } else if (r.type === "identify") {
      if (r.traits !== undefined) msg.traits = r.traits;
    } else if (r.type === "page" || r.type === "screen") {
      if (r.name !== undefined) msg.name = r.name;
      if (r.category !== undefined) msg.category = r.category;
      if (r.properties !== undefined) msg.properties = r.properties;
    } else if (r.type === "group") {
      msg.groupId = r.groupId;
      if (r.traits !== undefined) msg.traits = r.traits;
    } else if (r.type === "alias") {
      msg.userId = userId ?? "usr-alias1";
      msg.previousId = r.previousId;
    }
    if (Object.keys(ctx).length > 0) msg.context = ctx;
    if (r.integrations !== undefined) msg.integrations = r.integrations;
    return msg as IngestMessage;
  });

describe("C2: round-trip property (1000 runs)", () => {
  it("C2: toIngest(fromIngest(m)) deep-equals canonicalizeIngest(m)", () => {
    fc.assert(
      fc.property(validMessageArb, fc.boolean(), (message, isPlanned) => {
        const generatedId = "01940f9a-0000-7000-8000-000000000001";
        const ce = fromIngest(message, {
          ...BASE_OPTIONS,
          generateId: () => generatedId,
          planned:
            message.type === "track" && isPlanned
              ? { slug: "order_completed", major: 1 }
              : undefined,
        });
        const roundTripped = toIngest(ce);
        const canonical = canonicalizeIngest(message, {
          receivedAt: BASE_OPTIONS.receivedAt,
          generatedId,
        });
        expect(roundTripped).toEqual(canonical);
      }),
      { numRuns: 1000 },
    );
  });
});

describe("C5: no direct identifier appears in any envelope attribute", () => {
  const distinctiveIdArb = (prefix: string) =>
    fc.stringMatching(/^[a-z0-9]{24,36}$/).map((s) => `${prefix}_${s}`);

  it("C5: userId, anonymousId, groupId, previousId never appear in envelope attributes", () => {
    fc.assert(
      fc.property(
        distinctiveIdArb("uid_secret"),
        distinctiveIdArb("aid_secret"),
        distinctiveIdArb("gid_secret"),
        distinctiveIdArb("pid_secret"),
        fc.constantFrom<CoreCallType>("identify", "track", "page", "screen", "group", "alias"),
        (userId, anonymousId, groupId, previousId, callType) => {
          const msg: IngestMessage = {
            type: callType,
            messageId: "msg-c5-test",
            userId,
            anonymousId,
            ...(callType === "track" ? { event: "Order Completed" } : {}),
            ...(callType === "group" ? { groupId } : {}),
            ...(callType === "alias" ? { previousId } : {}),
          };

          const ce = fromIngest(msg, {
            ...BASE_OPTIONS,
            planned: callType === "track" ? { slug: "order_completed", major: 1 } : undefined,
          });

          const envelopeEntries = Object.entries(ce).filter(([k]) => k !== "data");
          const envelopeText = JSON.stringify(Object.fromEntries(envelopeEntries));

          expect(ce).not.toHaveProperty("subject");
          expect(envelopeText).not.toContain(userId);
          expect(envelopeText).not.toContain(anonymousId);
          expect(envelopeText).not.toContain(groupId);
          expect(envelopeText).not.toContain(previousId);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("Lossless numbers (CE-numbers)", () => {
  it("preserves integers above 2^53 and high-precision decimals through parse, Ajv validation, CloudEvents SDK, and serialization", () => {
    const rawJson = `{
      "type": "track",
      "messageId": "msg-7d21be03",
      "timestamp": "2026-12-10T11:14:03.120Z",
      "anonymousId": "a1b2c3",
      "event": "Order Completed",
      "properties": {
        "order_id": "o_10",
        "revenue": 19.99,
        "currency": "EUR",
        "ledger_id": 12345678901234567890,
        "balance": -9007199254740993,
        "rate": 0.1000000000000000000001
      }
    }`;

    // 1. Parse losslessly
    const parsed = parseJsonLossless(rawJson) as IngestMessage;

    // 2. Validate against OAE track JSON Schema (via Ajv)
    const validator = new Validator(ingestSchemas());
    const validateTrack = validator.compileSchema({ $ref: "track.schema.json" });
    const valid = validateTrack(toValidationView(parsed));
    expect(valid).toBe(true);

    // 3. Map through fromIngest (which constructs & validates via the CloudEvents SDK)
    const ce = fromIngest(parsed, {
      ...BASE_OPTIONS,
      planned: { slug: "order_completed", major: 1 },
      dataschema: "https://schemas.example.com/oae/events/track/order_completed/1.0.0.json",
    });

    // 4. Serialize back to JSON
    const serialized = stringifyJsonLossless(ce);

    expect(serialized).toContain('"ledger_id":12345678901234567890');
    expect(serialized).toContain('"balance":-9007199254740993');
    expect(serialized).toContain('"rate":0.1000000000000000000001');
  });
});
