import { OaeClient } from "@openanalyticsevents/node";

export async function sendEvent(url: string) {
  const client = new OaeClient({ url, writeKey: "tck_write_key" });
  client.track({ userId: "example-user", event: "Node Quickstart" });
  await client.close();
}
