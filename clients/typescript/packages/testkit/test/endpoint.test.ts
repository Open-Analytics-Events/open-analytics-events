import { describe, expect, it } from "vitest";
import {
  MESSAGES,
  failingRules,
  isObject,
  jsonDir,
  validate,
  type Json,
} from "@openanalyticsevents/spec";
import { createTestReceiver, startTestEndpoint } from "../src/index.ts";

const writeKey = "tck_write_key";
const basic = `Basic ${Buffer.from(`${writeKey}:`).toString("base64")}`;
const message = {
  type: "track",
  event: "Test Event",
  anonymousId: "test-user",
  messageId: "test-id",
};
const cases = jsonDir(MESSAGES).map(
  ([, fixture]) =>
    fixture as {
      id: string;
      schema: string;
      valid: boolean;
      message: Json;
      reason?: { rule: string; pointer: string };
    },
);

function send(
  receiver: ReturnType<typeof createTestReceiver>,
  path: string,
  body: string,
  headers: Record<string, string>,
) {
  return receiver.receive({
    method: "POST",
    path: `/v1/${path}`,
    body,
    headers,
    byteLength: Buffer.byteLength(body),
  });
}

function post(
  receiver: ReturnType<typeof createTestReceiver>,
  path: string,
  payload: Json,
  contentType = "application/json",
) {
  const headers: Record<string, string> = { "content-type": contentType };
  if (!isObject(payload) || !("writeKey" in payload)) headers.authorization = basic;
  const response = send(receiver, path, JSON.stringify(payload), headers);
  if ("error" in response) throw new Error(response.error);
  return response;
}

describe("message vectors at the HTTP receiver", () => {
  const receiver = createTestReceiver({ writeKey });
  it.each(cases)("$id", (fixture) => {
    const response = post(receiver, fixture.schema, fixture.message);
    if (fixture.valid) {
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ success: true });
      return;
    }
    const { pointer, rule } = fixture.reason!;
    // Message cases validate the literal schema. A single-call HTTP path supplies a missing type.
    if (fixture.id === "msg-type-missing") {
      expect(failingRules("track.schema.json", fixture.message, pointer)).toContain(rule);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ success: true });
      return;
    }
    if (fixture.schema === "batch" && pointer.startsWith("/batch/")) {
      expect(response.status).toBe(200);
      const index = Number(pointer.split("/")[2]);
      expect(response.body).toEqual({
        success: true,
        rejected: [{ index, code: "schema_violation" }],
      });
      return;
    }
    expect(response.status).toBe(fixture.schema === "batch" ? 400 : 422);
    expect((response.body as { errors: Json }).errors).toContainEqual(
      expect.objectContaining({ pointer }),
    );
  });
});

it("validates transport details and only records accepted messages", () => {
  const receiver = createTestReceiver({ writeKey, maxMessageBytes: 140, maxRequestBytes: 350 });
  const headers = { authorization: basic, "content-type": "application/json" };
  expect(send(receiver, "track", "{", headers)).toMatchObject({ status: 400 });
  expect(
    send(receiver, "track", JSON.stringify(message), { ...headers, authorization: "Basic bad" }),
  ).toMatchObject({ status: 401 });
  expect(send(receiver, "track", JSON.stringify({ ...message, writeKey }), headers)).toMatchObject({
    status: 401,
  });
  expect(
    send(receiver, "track", JSON.stringify(message), {
      ...headers,
      "content-type": "application/octet-stream",
    }),
  ).toMatchObject({ status: 415 });
  expect(post(receiver, "track", { ...message, properties: { text: "é".repeat(55) } }).status).toBe(
    413,
  );
  expect(post(receiver, "batch", { batch: Array.from({ length: 6 }, () => message) }).status).toBe(
    413,
  );
  expect(
    post(
      receiver,
      "batch",
      { batch: [message], context: { sessionId: "test-session" } },
      "text/plain;charset=UTF-8",
    ).status,
  ).toBe(200);
  expect(receiver.requests).toHaveLength(7);
  expect(receiver.messages).toEqual([{ ...message, context: { sessionId: "test-session" } }]);
});

it("counts the encoded bytes of batch items, including internal whitespace and escapes", () => {
  const headers = { authorization: basic, "content-type": "application/json" };
  const item = JSON.stringify({ ...message, properties: { text: 'é, } ] "' } });
  const batch = `{"nested":{"batch": [${item}]},"b\\u0061tch":[${item}]}`;
  const limit = Buffer.byteLength(item);
  expect(
    send(createTestReceiver({ maxMessageBytes: limit }), "batch", batch, headers),
  ).toMatchObject({ status: 200 });
  const padded = batch.replace(`:[${item}]}`, `:[{ ${item.slice(1)}]}`);
  expect(
    send(createTestReceiver({ maxMessageBytes: limit }), "batch", padded, headers),
  ).toMatchObject({ status: 413 });
});

it("can inject an HTTP failure and a network failure before accepting a request", () => {
  const receiver = createTestReceiver({
    writeKey,
    faults: [{ status: 503, headers: { "Retry-After": "0" } }, { error: "network" }],
  });
  expect(post(receiver, "track", message)).toEqual({
    status: 503,
    headers: { "Retry-After": "0" },
  });
  expect(() => post(receiver, "track", message)).toThrow("network");
  expect(receiver.messages).toEqual([]);
  expect(post(receiver, "track", message).status).toBe(200);
  expect(receiver.messages).toEqual([message]);
  expect(receiver.requests).toHaveLength(3);
  expect(validate("track.schema.json", receiver.messages[0]!)).toEqual([]);
});

it("exposes the receiver over HTTP and closes the listener", async () => {
  const endpoint = await startTestEndpoint({ writeKey });
  try {
    const response = await fetch(`${endpoint.url}/v1/track`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: basic },
      body: JSON.stringify(message),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(endpoint.messages).toEqual([message]);
  } finally {
    await endpoint.close();
  }
});

it("lets a page on another origin send, and read Retry-After", async () => {
  const accepted: string[] = [];
  const endpoint = await startTestEndpoint({
    faults: [{ status: 503, headers: { "Retry-After": "0" } }],
    onAccept: ({ messageId }) => accepted.push(String(messageId)),
  });
  try {
    const url = `${endpoint.url}/v1/track`;
    const origin = "http://app.example.test";
    const preflight = await fetch(url, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-headers")).toBe(
      "authorization,content-type",
    );
    expect(endpoint.requests).toHaveLength(0);

    const post = () =>
      fetch(url, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json", Authorization: basic },
        body: JSON.stringify(message),
      });
    const failed = await post();
    expect(failed.headers.get("access-control-allow-origin")).toBe("*");
    expect(failed.headers.get("access-control-expose-headers")).toBe("Retry-After");
    expect(accepted).toEqual([]);
    expect((await post()).headers.get("access-control-allow-origin")).toBe("*");
    expect(accepted).toEqual(["test-id"]);
  } finally {
    await endpoint.close();
  }
});
