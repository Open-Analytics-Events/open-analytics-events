// Step 1: the messages of the calls, judged by the TCK's message cases and the ingest schemas.
import { describe, expect, it } from "vitest";
import { validate } from "../../spec/test/format";
import { buildMessage, defaultSources } from "../src/index.ts";
import { messageCases } from "./kit.ts";

/** The rules `B-invalid-call` has a library check itself. */
const LIBRARY_RULES = new Set([
  "M-call-required",
  "M-track-event",
  "M-group-id",
  "M-alias-previous-id",
  "M-alias-user-id",
  "M-identity-least-one",
  "M-identity-ids",
  "M-object-fields",
]);

const stamp = { messageId: "0192a0de-0f3a-7cc0-8f2e-000000000000", now: Date.UTC(2026, 11, 10) };
const calls = messageCases().filter((c) => c.schema !== "batch");

describe("TCK message cases", () => {
  for (const c of calls) {
    // `type` and `messageId` are the library's own: a call cannot get them wrong.
    const type = c.message.type;
    const fields = Object.fromEntries(
      Object.entries(c.message).filter(([key]) => key !== "type" && key !== "messageId"),
    );
    const built = () => buildMessage(c.schema as never, fields, stamp);

    if (c.valid) {
      it(`${c.id}: builds a valid ${type} message`, () => {
        const message = built();
        expect(message).toBeDefined();
        expect(validate(`${c.schema}.schema.json`, message as never)).toEqual([]);
      });
    } else if (
      LIBRARY_RULES.has(c.reason!.rule) &&
      !["/type", "/messageId"].includes(c.reason!.pointer)
    ) {
      it(`${c.id}: the library does not send it`, () => {
        expect(built()).toBeUndefined();
      });
    }
  }

  it("covers every rule the library checks, except those only a foreign sender can break", () => {
    const seen = new Set(calls.filter((c) => !c.valid).map((c) => c.reason!.rule));
    expect([...LIBRARY_RULES].filter((rule) => !seen.has(rule))).toEqual([]);
  });
});

describe("buildMessage", () => {
  const ids = { ...stamp, anonymousId: "visitor-1", sessionId: "session-1" };

  it("keeps a copy: later changes by the application do not reach the message", () => {
    const properties = { plan: "free" };
    const message = buildMessage("track", { event: "a", properties }, ids);
    properties.plan = "paid";
    expect(message?.properties).toEqual({ plan: "free" });
  });

  it("writes specVersion itself and keeps other context keys", () => {
    const message = buildMessage(
      "page",
      { context: { oae: { foo: 1 }, page: { path: "/" } } },
      ids,
    );
    expect(message?.context).toEqual({
      sessionId: "session-1",
      page: { path: "/" },
      oae: { specVersion: "1.0" },
    });
  });

  it("does not let an undefined field remove the library's value", () => {
    const message = buildMessage("page", { anonymousId: undefined }, ids);
    expect(message?.anonymousId).toBe("visitor-1");
  });

  it("returns undefined instead of throwing for what JSON cannot hold", () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(buildMessage("page", { properties: cycle }, ids)).toBeUndefined();
    expect(buildMessage("page", { properties: { n: 1n } }, ids)).toBeUndefined();
  });

  it("gets UUIDv7 ids by default", () => {
    expect(defaultSources.ids()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
  });
});
