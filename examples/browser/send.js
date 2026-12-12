import { OaeClient } from "@openanalyticsevents/browser";

/** @param {string} url The receiver's address. */
export async function sendEvent(url) {
  const client = new OaeClient({ url, writeKey: "tck_write_key" });
  client.setConsent(true);
  client.track({ event: "Browser Quickstart" });
  await client.close();
}
