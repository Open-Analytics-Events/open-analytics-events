import { describe, expect, it } from "vitest";
import { createClient as browser } from "../../browser/tck/adapter.ts";
import { createClient as node } from "../../node/tck/adapter.ts";
import { clientCases } from "../../core/test/kit.ts";
import type { CreateTckClient } from "../../core/src/index.ts";
import { assertCase, version } from "../src/conformance.ts";

const cases = clientCases();
for (const [client, adapter] of Object.entries({ browser, node })) {
  describe(`TCK ${version} ${client}`, () => {
    for (const c of cases) it(c.id, () => assertCase(client, c, adapter));
  });
}

it("reports the case id when a deliberately wrong adapter fails", async () => {
  const c = cases.find(({ id }) => id === "client-auth-basic")!;
  const wrong: CreateTckClient = (config, sources, transport, onReport) =>
    node(
      config,
      sources,
      { send: (request) => transport.send({ ...request, path: "/v1/track" }) },
      onReport,
    );
  await expect(assertCase("wrong adapter", c, wrong)).rejects.toThrow(
    `TCK ${version} wrong adapter client-auth-basic: request 0 metadata`,
  );
});
