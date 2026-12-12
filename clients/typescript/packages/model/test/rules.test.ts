import { describe, expect, it } from "vitest";
import { CALL_TYPES, hasIdentity, isSendable, SPEC_VERSION, type Message } from "../src/index.ts";

describe("isSendable", () => {
  const cases: [string, unknown, boolean][] = [
    ["track", { type: "track", event: "Signed up", userId: "u" }, true],
    [
      "track with properties",
      { type: "track", event: "e", anonymousId: "a", properties: { n: 2 ** 53 + 1 } },
      true,
    ],
    ["track without event", { type: "track", userId: "u" }, false],
    ["track with an empty event", { type: "track", event: "", userId: "u" }, false],
    [
      "track with a 200 character event",
      { type: "track", event: "é".repeat(200), userId: "u" },
      true,
    ],
    [
      "track with a 201 character event",
      { type: "track", event: "é".repeat(201), userId: "u" },
      false,
    ],
    [
      "identify",
      { type: "identify", anonymousId: "a", traits: { email: "e@x.io", custom: 1 } },
      true,
    ],
    ["identify without identity", { type: "identify" }, false],
    ["identify with an empty userId", { type: "identify", userId: "" }, false],
    ["page", { type: "page", userId: "u", name: "Home" }, true],
    ["track with string traits", { type: "track", event: "e", userId: "u", traits: "no" }, false],
    ["identify with string properties", { type: "identify", userId: "u", properties: "no" }, false],
    ["page with string properties", { type: "page", userId: "u", properties: "no" }, false],
    ["screen", { type: "screen", anonymousId: "a" }, true],
    ["group", { type: "group", userId: "u", groupId: "g" }, true],
    ["group without groupId", { type: "group", userId: "u" }, false],
    [
      "group with an array of traits",
      { type: "group", userId: "u", groupId: "g", traits: [] },
      false,
    ],
    ["alias", { type: "alias", userId: "u", previousId: "p" }, true],
    ["alias without userId", { type: "alias", anonymousId: "a", previousId: "p" }, false],
    ["alias with an empty previousId", { type: "alias", userId: "u", previousId: "" }, false],
    ["with an array as context", { type: "page", userId: "u", context: [] }, false],
    ["with a string as integrations", { type: "page", userId: "u", integrations: "all" }, false],
  ];
  for (const [name, message, expected] of cases) {
    it(`says ${expected} for a ${name}`, () => {
      expect(isSendable(message as Message)).toBe(expected);
    });
  }

  it("never throws, whatever the values", () => {
    const odd = [
      { type: "track", event: undefined, userId: undefined, context: { consent: null } },
      {
        type: "identify",
        traits: Object.create(null) as Record<string, unknown>,
        anonymousId: "a",
      },
      { type: "group", groupId: Symbol("g") as unknown as string, anonymousId: "a" },
    ] as unknown as Message[];
    for (const message of odd) expect(() => isSendable(message)).not.toThrow();
  });
});

describe("the model constants", () => {
  it("names the six calls and the format version", () => {
    expect([...CALL_TYPES]).toEqual(["identify", "track", "page", "screen", "group", "alias"]);
    expect(SPEC_VERSION).toBe("1.0");
  });

  it("sees an identity that is present and filled", () => {
    expect(hasIdentity({ userId: "u" })).toBe(true);
    expect(hasIdentity({ anonymousId: "a", userId: "" })).toBe(false);
    expect(hasIdentity({})).toBe(false);
  });
});
