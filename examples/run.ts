import { deepStrictEqual } from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { withBrowser } from "../clients/typescript/packages/browser/tck/http.ts";
import { startTestEndpoint } from "@openanalyticsevents/testkit";
import { sendEvent } from "./node/send.ts";

const client = process.argv[2];
const titles = { browser: "Browser", node: "Node", java: "Java" };
if (client !== "browser" && client !== "node" && client !== "java") {
  throw new Error("Choose browser, node, or java");
}
const endpoint = await startTestEndpoint();
try {
  if (client === "browser") {
    await withBrowser(async (_, openApp) => {
      // The page has its own origin, as an application does.
      const page = await openApp();
      await page.route("**/quickstart.js", (route) =>
        route.fulfill({ path: fileURLToPath(new URL("./browser/send.js", import.meta.url)) }),
      );
      await page.evaluate(async (url) => {
        const path = "/quickstart.js";
        const example = await import(path);
        await example.sendEvent(url);
      }, endpoint.url);
    });
  } else if (client === "node") {
    await sendEvent(endpoint.url);
  } else {
    const source = fileURLToPath(new URL("./java/SendEvent.java", import.meta.url));
    await promisify(execFile)(
      "./mvnw",
      [
        "-B",
        "-q",
        "-ntp",
        "test",
        "-Dtest=Quickstart",
        "-Dsurefire.failIfNoSpecifiedTests=false",
        `-Doae.example.source=${source}`,
        `-Doae.example.url=${endpoint.url}`,
      ],
      { cwd: fileURLToPath(new URL("../clients/java/", import.meta.url)) },
    );
  }
  const event = `${titles[client]} Quickstart`;
  deepStrictEqual(
    endpoint.messages.map((message) => [message.type, message.event]),
    [["track", event]],
  );
  console.log(`Accepted ${event} (${endpoint.messages[0]!.messageId})`);
} finally {
  await endpoint.close();
}
