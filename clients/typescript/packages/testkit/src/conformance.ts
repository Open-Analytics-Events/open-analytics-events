import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { join } from "node:path";
import { isObject, object, readJson, TCK, type JsonObject } from "@openanalyticsevents/spec";
import { runCase, type ClientCase } from "../../core/test/kit.ts";
import type { CreateTckClient } from "../../core/src/index.ts";
import { createTestReceiver, type RecordedRequest } from "./index.ts";

export const version = object(readJson(join(TCK, "tck.json"))).tckVersion;

/** Compare the capture against the versioned TCK expectations. */
export async function assertCase(client: string, c: ClientCase, adapter: CreateTckClient) {
  const label = `TCK ${version} ${client} ${c.id}`;
  try {
    const result = await runCase(c, adapter);
    equal(
      result.closed,
      c.steps.some((step) => "close" in step) ? true : undefined,
      "close completion",
    );
    equal(result.pending, 0, "pending work at end of case");
    deepStrictEqual(result.reports, c.expect.reports, "delivery reports");
    const expectedRequests = c.expect.requests as JsonObject[];
    const actualRequests = result.requests as JsonObject[];
    equal(actualRequests.length, expectedRequests.length, "request count");
    for (const [index, actual] of actualRequests.entries()) {
      const expected = expectedRequests[index]!;
      const { body: actualBody, ...actualMetadata } = actual;
      const { body: expectedBody, ...expectedMetadata } = expected;
      deepStrictEqual(actualMetadata, expectedMetadata, `request ${index} metadata`);
      const { batch: actualBatch, ...actualEnvelope } = object(actualBody!);
      const { batch: expectedBatch, ...expectedEnvelope } = object(expectedBody!);
      deepStrictEqual(actualEnvelope, expectedEnvelope, `request ${index} envelope`);
      ok(Array.isArray(actualBatch) && Array.isArray(expectedBatch));
      equal(actualBatch.length, expectedBatch.length, `request ${index} batch size`);
      for (const [position, message] of actualBatch.entries()) {
        const { context: actualContext, ...actualFields } = object(message);
        const { context: expectedContext, ...expectedFields } = object(expectedBatch[position]!);
        const browserUserId =
          client === "browser"
            ? c.expect.browserUserIds?.[String(expectedFields.messageId)]
            : undefined;
        if (browserUserId !== undefined) expectedFields.userId = browserUserId;
        deepStrictEqual(actualFields, expectedFields, `request ${index} message ${position}`);
        if (expectedContext !== undefined) {
          const context = object(actualContext!);
          for (const [key, value] of Object.entries(object(expectedContext))) {
            deepStrictEqual(
              context[key],
              value,
              `request ${index} message ${position} context.${key}`,
            );
          }
        } else if (actualContext !== undefined) {
          ok(isObject(actualContext), `request ${index} message ${position} context`);
        }
      }
    }

    const receiver = createTestReceiver({ writeKey: c.config.writeKey });
    const accepted: string[] = [];
    const attempted = new Map<string, RecordedRequest>();
    for (const [index, { request, answer }] of result.attempts.entries()) {
      const recorded = {
        ...request,
        headers: Object.fromEntries(
          Object.entries(request.headers).map(([key, value]) => [key.toLowerCase(), value]),
        ),
        byteLength: Buffer.byteLength(request.body),
      };
      const checked = receiver.receive(recorded);
      deepStrictEqual(
        checked,
        { status: 200, body: { success: true } },
        `request ${index} receiver validation`,
      );
      const batch = object(actualRequests[index]!.body!).batch as JsonObject[];
      const rejected =
        answer && "status" in answer
          ? ((answer.body as { rejected?: { index: number }[] } | undefined)?.rejected ?? [])
          : [];
      for (const [position, message] of batch.entries()) {
        const id = String(message.messageId);
        const previous = attempted.get(id);
        if (previous) deepStrictEqual(recorded, previous, `retry of ${id}`);
        attempted.set(id, recorded);
        if (
          answer &&
          "status" in answer &&
          answer.status === 200 &&
          !rejected.some((item) => item.index === position)
        )
          accepted.push(id);
      }
    }
    equal(new Set(accepted).size, accepted.length, "each accepted message arrives once");
    deepStrictEqual(
      accepted,
      result.reports
        .filter((report) => report.code === "delivered")
        .map((report) => report.messageId),
      "accepted message IDs and delivered reports",
    );
  } catch (error) {
    throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}
