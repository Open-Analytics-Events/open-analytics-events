import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { RESERVED_UNPLANNED_SLUG, slug, typeFor } from "../src/index.ts";

describe("C3: slugs and type names", () => {
  const documentedExamples: readonly [string, string | null][] = [
    ["Order Completed", "order_completed"],
    ["Signed Up!", "signed_up"],
    ["Café Opened", "cafe_opened"],
    ["2FA Enabled", "e_2fa_enabled"],
    ["  --  ", null],
  ];

  const extraTableCases: readonly [string, string | null][] = [
    ["order completed", "order_completed"],
    ["ORDER_COMPLETED", "order_completed"],
    ["  Order   Completed  ", "order_completed"],
    ["___leading_and_trailing___", "leading_and_trailing"],
    ["a-b-c", "a_b_c"],
    ["a/b/c", "a_b_c"],
    ["a.b.c", "a_b_c"],
    ["a::b::c", "a_b_c"],
    ["camelCaseEvent", "camelcaseevent"],
    ["Naïve Façade", "naive_facade"],
    ["Über Zürich", "uber_zurich"],
    ["Ångström", "angstrom"],
    ["résumé_uploaded", "resume_uploaded"],
    ["0", "e_0"],
    ["123", "e_123"],
    ["99 bottles", "e_99_bottles"],
    ["3rd Party Auth", "e_3rd_party_auth"],
    ["v2_checkout", "v2_checkout"],
    ["a1b2c3", "a1b2c3"],
    ["", null],
    ["   ", null],
    ["!!!@@@###", null],
    ["日本語", null],
    ["🚀🎉", null],
    ["🔥 Order 🔥", "order"],
    ["hello\tworld\nnow", "hello_world_now"],
    ["foo's bar", "foo_s_bar"],
    ["100% Complete", "e_100_complete"],
    ["a".repeat(64), "a".repeat(64)],
    ["a".repeat(80), "a".repeat(64)],
    [`${"a".repeat(63)}_b`, "a".repeat(63)],
    [`${"9".repeat(64)}`, `e_${"9".repeat(62)}`],
    ["e_2fa_enabled", "e_2fa_enabled"],
    ["__1st_step__", "e_1st_step"],
  ];

  it.each(documentedExamples)("C3 documented example: %j -> %j", (input, expected) => {
    const res = slug(input);
    if (expected === null) {
      expect(res).toEqual({ ok: false, code: "invalid_event_name" });
    } else {
      expect(res).toEqual({ ok: true, value: expected });
    }
  });

  it.each(extraTableCases)("C3 table case: %j -> %j", (input, expected) => {
    const res = slug(input);
    if (expected === null) {
      expect(res).toEqual({ ok: false, code: "invalid_event_name" });
    } else {
      expect(res).toEqual({ ok: true, value: expected });
    }
  });

  it("C3 property: slug(slug(x)) = slug(x) and output obeys [a-z][a-z0-9_]{0,63} without trailing _", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 120 }), (input) => {
        const first = slug(input);
        if (!first.ok) {
          expect(first.code).toBe("invalid_event_name");
          return;
        }
        expect(first.value.length).toBeGreaterThanOrEqual(1);
        expect(first.value.length).toBeLessThanOrEqual(64);
        expect(first.value).toMatch(/^[a-z][a-z0-9_]*$/);
        expect(first.value.endsWith("_")).toBe(false);

        const second = slug(first.value);
        expect(second).toEqual(first);
      }),
      { numRuns: 500 },
    );
  });

  it("C3 typeFor: six core calls, planned track, and unplanned track", () => {
    const prefix = "com.example.oae";
    expect(typeFor({ call: "identify", typePrefix: prefix })).toBe("com.example.oae.identify.v1");
    expect(typeFor({ call: "page", typePrefix: prefix })).toBe("com.example.oae.page.v1");
    expect(typeFor({ call: "screen", typePrefix: prefix })).toBe("com.example.oae.screen.v1");
    expect(typeFor({ call: "group", typePrefix: prefix })).toBe("com.example.oae.group.v1");
    expect(typeFor({ call: "alias", typePrefix: prefix })).toBe("com.example.oae.alias.v1");
    expect(typeFor({ call: "identify", typePrefix: prefix, major: 2 })).toBe(
      "com.example.oae.identify.v2",
    );
    expect(
      typeFor({
        call: "track",
        typePrefix: prefix,
        planned: true,
        slug: "order_completed",
        major: 1,
      }),
    ).toBe("com.example.oae.track.order_completed.v1");
    expect(
      typeFor({
        call: "track",
        typePrefix: prefix,
        planned: true,
        slug: "order_completed",
        major: 2,
      }),
    ).toBe("com.example.oae.track.order_completed.v2");
    expect(typeFor({ call: "track", typePrefix: prefix, planned: false })).toBe(
      `com.example.oae.track.${RESERVED_UNPLANNED_SLUG}.v1`,
    );
  });
});
