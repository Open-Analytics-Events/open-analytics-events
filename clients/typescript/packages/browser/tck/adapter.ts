// The TCK adapter of the Browser client. Not part of the package.
import { type CreateTckClient, HttpJsonTransport, tckSend } from "@openanalyticsevents/core";
import { OaeClient } from "../src/index.ts";

export const createClient: CreateTckClient = (config, sources, transport, onReport) => {
  const { writeKey = "tck_write_key", sessionId, anonymousId, ...options } = config;
  return new OaeClient({
    ...options,
    writeKey,
    url: "http://tck.invalid",
    transport: new HttpJsonTransport({ ...options, writeKey }, tckSend(transport)),
    ...(anonymousId ? { anonymousId } : {}),
    sessionId: () => sessionId,
    autoContext: false,
    consent: true,
    sources,
    onReport,
  });
};
