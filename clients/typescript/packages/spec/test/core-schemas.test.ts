import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const CORE_DIR = join(REPO, "registry", "core");
const CALLS = ["identify", "track", "page", "screen", "group", "alias"] as const;
type Call = (typeof CALLS)[number];

function loadValidator(call: Call) {
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  addFormats.default(ajv);
  ajv.addKeyword("x-oae-rule");
  const raw = readFileSync(join(CORE_DIR, call, "1.0.0.schema.json"), "utf8");
  const schema = JSON.parse(raw) as Record<string, unknown>;
  return { schema, validate: ajv.compile(schema) };
}

const VALID_EXAMPLES: Record<Call, Record<string, unknown>> = {
  identify: {
    userId: "user-123",
    anonymousId: "anon-456",
    traits: { plan: "pro", seats: 5 },
    context: { sessionId: "sess-1", consent: { analytics: true }, oae: { specVersion: "1.0" } },
    integrations: { all: true },
    originalTimestamp: "2026-04-01T12:00:00.000Z",
    sentAt: "2026-04-01T12:00:00.882Z",
    receivedAt: "2026-04-01T12:00:01.000Z",
  },
  track: {
    userId: "user-123",
    event: "Order Completed",
    properties: { order_id: "ord-1", revenue: 99.5, currency: "USD" },
    context: { sessionId: "sess-1", oae: { specVersion: "1.0" } },
    originalTimestamp: "2026-04-01T12:00:00.000Z",
    sentAt: "2026-04-01T12:00:00.882Z",
    receivedAt: "2026-04-01T12:00:01.000Z",
  },
  page: {
    anonymousId: "anon-456",
    name: "Pricing",
    category: "Marketing",
    properties: { path: "/pricing" },
    receivedAt: "2026-04-01T12:00:01.000Z",
  },
  screen: {
    userId: "user-123",
    name: "Checkout",
    category: "Store",
    properties: { step: 2 },
    receivedAt: "2026-04-01T12:00:01.000Z",
  },
  group: {
    userId: "user-123",
    groupId: "org-42",
    traits: { name: "Acme" },
    receivedAt: "2026-04-01T12:00:01.000Z",
  },
  alias: {
    userId: "user-123",
    previousId: "anon-456",
    receivedAt: "2026-04-01T12:00:01.000Z",
  },
};

describe("generated core data schemas", () => {
  for (const call of CALLS) {
    describe(call, () => {
      const { schema, validate } = loadValidator(call);

      it("has the expected $id under schemas.openanalyticsevents.io", () => {
        expect(schema.$id).toBe(
          `https://schemas.openanalyticsevents.io/oae/core/${call}/1.0.0.json`,
        );
      });

      it("accepts the mapped normative example", () => {
        expect(validate(VALID_EXAMPLES[call])).toBe(true);
      });

      it("accepts unknown top-level fields (open object)", () => {
        expect(validate({ ...VALID_EXAMPLES[call], customExtra: "ok" })).toBe(true);
      });

      it("rejects missing receivedAt", () => {
        const rest = { ...VALID_EXAMPLES[call] };
        delete rest.receivedAt;
        expect(validate(rest)).toBe(false);
      });

      it("rejects invalid date-time on receivedAt, sentAt, originalTimestamp", () => {
        expect(validate({ ...VALID_EXAMPLES[call], receivedAt: "not-a-date" })).toBe(false);
        expect(validate({ ...VALID_EXAMPLES[call], sentAt: "not-a-date" })).toBe(false);
        expect(validate({ ...VALID_EXAMPLES[call], originalTimestamp: "not-a-date" })).toBe(false);
      });

      it("rejects forbidden hoisted/auth fields in data", () => {
        for (const field of ["messageId", "type", "timestamp", "writeKey"]) {
          expect(validate({ ...VALID_EXAMPLES[call], [field]: "x" })).toBe(false);
        }
      });

      it("rejects traceparent and tracestate in data.context", () => {
        expect(
          validate({
            ...VALID_EXAMPLES[call],
            context: { traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01" },
          }),
        ).toBe(false);
        expect(
          validate({
            ...VALID_EXAMPLES[call],
            context: { tracestate: "congo=t61rcWkgMzE" },
          }),
        ).toBe(false);
      });

      it("rejects missing identity", () => {
        const copy = { ...VALID_EXAMPLES[call] };
        delete copy.userId;
        delete copy.anonymousId;
        expect(validate(copy)).toBe(false);
      });

      it("rejects empty userId or anonymousId", () => {
        expect(validate({ ...VALID_EXAMPLES[call], userId: "" })).toBe(false);
        expect(validate({ ...VALID_EXAMPLES[call], anonymousId: "" })).toBe(false);
      });

      it("rejects non-boolean consent value and wrong oae.specVersion", () => {
        expect(
          validate({ ...VALID_EXAMPLES[call], context: { consent: { analytics: "yes" } } }),
        ).toBe(false);
        expect(
          validate({ ...VALID_EXAMPLES[call], context: { oae: { specVersion: "2.0" } } }),
        ).toBe(false);
      });
    });
  }

  it("rejects call-specific invalid cases", () => {
    const track = loadValidator("track").validate;
    expect(track({ userId: "u1", receivedAt: "2026-04-01T12:00:01.000Z" })).toBe(false);
    expect(track({ userId: "u1", event: "", receivedAt: "2026-04-01T12:00:01.000Z" })).toBe(false);
    expect(
      track({ userId: "u1", event: "a".repeat(201), receivedAt: "2026-04-01T12:00:01.000Z" }),
    ).toBe(false);
    expect(
      track({
        userId: "u1",
        event: "E",
        properties: "nope",
        receivedAt: "2026-04-01T12:00:01.000Z",
      }),
    ).toBe(false);

    const group = loadValidator("group").validate;
    expect(group({ userId: "u1", receivedAt: "2026-04-01T12:00:01.000Z" })).toBe(false);
    expect(group({ userId: "u1", groupId: "", receivedAt: "2026-04-01T12:00:01.000Z" })).toBe(
      false,
    );

    const alias = loadValidator("alias").validate;
    expect(
      alias({ anonymousId: "a1", previousId: "p1", receivedAt: "2026-04-01T12:00:01.000Z" }),
    ).toBe(false);
    expect(alias({ userId: "u1", receivedAt: "2026-04-01T12:00:01.000Z" })).toBe(false);
    expect(alias({ userId: "u1", previousId: "", receivedAt: "2026-04-01T12:00:01.000Z" })).toBe(
      false,
    );
  });
});
