import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";

const browserPackage = fileURLToPath(new URL("../", import.meta.url));
const work = join(browserPackage, "../../../../work/tmp");
const uuid = join(browserPackage, "node_modules/uuid/dist");
const tsc = join(browserPackage, "../../node_modules/typescript/bin/tsc");

const pageHtml = `<!doctype html><meta charset="utf-8"><title>OAE test</title>
<script type="importmap">{"imports":{"@openanalyticsevents/browser":"/js/browser/src/index.js","@openanalyticsevents/core":"/js/core/src/index.js","@openanalyticsevents/model":"/js/model/src/index.js","uuid":"/uuid/index.js"}}</script>`;

/** Compile the same modules a web page imports and run tests in one Chromium process. */
export async function withBrowser(
  test: (open: (origin: string) => Promise<Page>, openApp: () => Promise<Page>) => Promise<void>,
) {
  await mkdir(work, { recursive: true });
  const build = await mkdtemp(join(work, "oae-browser-"));
  let browser: Browser | undefined;
  let app: Server | undefined;
  try {
    // The model is a dependency of the core: each package is compiled on its own. The common root
    // keeps their files apart under /js/<package>/src, unlike the flat layout they are published in.
    for (const dir of [
      browserPackage,
      join(browserPackage, "../core"),
      join(browserPackage, "../model"),
    ]) {
      execFileSync(
        process.execPath,
        [
          tsc,
          "-p",
          join(dir, "tsconfig.build.json"),
          "--rootDir",
          join(browserPackage, ".."),
          "--outDir",
          build,
        ],
        { stdio: "inherit" },
      );
    }
    browser = await chromium.launch();
    const running = browser;
    const open = async (origin: string, served = false) => {
      const page = await running.newPage();
      await page.route(`${origin}/**`, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const path = new URL(route.request().url()).pathname;
        if (path === "/" && !served)
          return route.fulfill({ contentType: "text/html", body: pageHtml });
        if (path === "/") return route.continue();
        const js = /^\/js\/((?:browser|core|model)\/src\/[a-z-]+\.js)$/.exec(path);
        const uuidModule = /^\/uuid\/([A-Za-z0-9-]+\.js)$/.exec(path);
        if (js) return route.fulfill({ path: join(build, js[1]!) });
        if (uuidModule) return route.fulfill({ path: join(uuid, uuidModule[1]!) });
        return route.fulfill({ status: 404 });
      });
      await page.goto(origin);
      return page;
    };
    // An application on its own origin. The page comes from a real server: Chromium lets only a page
    // served from loopback call another loopback port, and a page made up by a route is not one.
    const openApp = async () => {
      if (!app) {
        const server = createServer((_, res) =>
          res.writeHead(200, { "Content-Type": "text/html" }).end(pageHtml),
        );
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        app = server;
      }
      const address = app.address();
      if (!address || typeof address === "string") throw new Error("Expected a TCP address");
      return open(`http://localhost:${address.port}`, true);
    };
    await test(open, openApp);
  } finally {
    try {
      await browser?.close();
      app?.closeAllConnections();
      app?.close();
    } finally {
      await rm(build, { recursive: true, force: true });
    }
  }
}
