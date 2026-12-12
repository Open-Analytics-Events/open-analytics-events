// Step 5: the TCK's client cases, through the adapter.
import { describe, expect, it } from "vitest";
import { clientCases, runCase } from "../../core/test/kit.ts";
import { createClient } from "../tck/adapter.ts";

describe("TCK client cases through the Browser adapter", () => {
  for (const c of clientCases()) {
    it(c.id, async () => {
      const outcome = await runCase(c, createClient);
      expect(outcome.reports).toEqual(c.expect.reports);
      expect(outcome.requests).toMatchObject(c.expect.requests);
      expect(outcome.requests).toHaveLength(c.expect.requests.length);
      expect(outcome.closed).not.toBe(false);
    });
  }
});
