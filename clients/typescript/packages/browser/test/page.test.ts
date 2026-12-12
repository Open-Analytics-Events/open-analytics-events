// Step 4: a real page. The sources are compiled as they would ship and loaded by Chromium.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKSPACE = join(PACKAGE, "../..");
const BUILD = join(WORKSPACE, "../../work/tmp/browser-build");
const UUID = join(PACKAGE, "node_modules/uuid/dist");

const PAGE = `<!doctype html><title>Checkout</title>
<script type="importmap">{ "imports": {
  "@openanalyticsevents/core": "/js/core/src/index.js",
  "@openanalyticsevents/model": "/js/model/src/index.js",
  "uuid": "/uuid/index.js"
} }</script>
<script type="module">
  import { OaeClient } from "/js/browser/src/index.js";
  const client = new OaeClient({ url: location.origin, writeKey: "test_key", flushIntervalMs: 60000, consent: true });
  client.track({ event: "queued at unload" });
  window.ready = true;
</script>`;

const received: { contentType: string | undefined; body: string }[] = [];
const server = createServer((request, response) => {
  const url = request.url!;
  if (request.method === "POST") {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      received.push({ contentType: request.headers["content-type"], body });
      response.end('{"success":true}');
    });
    return;
  }
  const [root, file] = url.startsWith("/js/")
    ? [BUILD, url.slice(4)]
    : url.startsWith("/uuid/")
      ? [UUID, url.slice(6)]
      : ["", ""];
  if (url === "/opener")
    return response.writeHead(200, { "Content-Type": "text/html" }).end("<!doctype html>");
  if (!root) return response.writeHead(200, { "Content-Type": "text/html" }).end(PAGE);
  try {
    const content = readFileSync(join(root, normalize(`/${file}`)));
    response.writeHead(200, { "Content-Type": "text/javascript" }).end(content);
  } catch {
    response.writeHead(404).end();
  }
});

let browser: Browser;
beforeAll(async () => {
  const tsc = join(WORKSPACE, "node_modules/typescript/bin/tsc");
  // The model is a dependency of the core, and the core of the browser package's compiler: each is compiled
  // on its own.
  for (const dir of [PACKAGE, join(PACKAGE, "../core"), join(PACKAGE, "../model")]) {
    execFileSync(process.execPath, [
      tsc,
      "-p",
      join(dir, "tsconfig.build.json"),
      "--outDir",
      BUILD,
    ]);
  }
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server.closeAllConnections();
  server.close();
});

/** A tab with the client and one queued event, opened by another page so that a script may close it. */
async function openTab() {
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const opener = await browser.newPage();
  await opener.goto(`${origin}/opener`);
  const [page] = await Promise.all([
    opener.waitForEvent("popup"),
    opener.evaluate("void window.open('/')"),
  ]);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction("window.ready === true");
  expect(errors).toEqual([]);
  expect(received).toHaveLength(0);
  return page;
}

const leaving = {
  "the tab is closed": (page: Page) => page.evaluate("window.close()"),
  "the visitor navigates away": (page: Page) => page.goto("about:blank"),
};

describe("in a browser", () => {
  for (const [how, leave] of Object.entries(leaving)) {
    it(`sends what is queued when ${how}`, async () => {
      received.length = 0;
      const page = await openTab();

      await leave(page);

      await expect.poll(() => received.length, { timeout: 5000 }).toBe(1);
      expect(received[0]!.contentType).toMatch(/^text\/plain/);
      const body = JSON.parse(received[0]!.body);
      expect(body.writeKey).toBe("test_key");
      expect(body.batch).toMatchObject([
        { event: "queued at unload", context: { page: { title: "Checkout", path: "/" } } },
      ]);
    }, 30_000);
  }
});
