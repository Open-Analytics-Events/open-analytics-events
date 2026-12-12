import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { withBrowser } from "../../browser/tck/http.ts";
import { OaeClient as NodeClient, type Report } from "../../node/src/index.ts";
import { startTestEndpoint, type Fault } from "../src/index.ts";
import { version } from "../src/conformance.ts";

const modes = ["plain", "retry"] as const;
type Mode = (typeof modes)[number];
type Endpoint = Awaited<ReturnType<typeof startTestEndpoint>>;
const writeKey = "tck_write_key";
const userId = "example-user";
const calls = ["identify", "track", "page", "screen", "group", "alias"];

const endpointFor = (mode: Mode) => {
  const faults: Fault[] =
    mode === "retry" ? [{ status: 503, headers: { "Retry-After": "0" } }] : [];
  return startTestEndpoint({ faults, writeKey });
};

function check(
  client: string,
  mode: Mode,
  endpoint: Endpoint,
  reports?: Pick<Report, "code" | "messageId">[],
) {
  const label = `TCK ${version} ${client} http-${mode}`;
  try {
    deepStrictEqual(
      endpoint.messages.map(({ type }) => type),
      calls,
      "accepted call order",
    );
    const ids = endpoint.messages.map(({ messageId }) => messageId);
    ok(
      ids.every((id) => typeof id === "string" && id.length > 0),
      "non-empty messageIds",
    );
    equal(new Set(ids).size, calls.length, "each accepted message arrives once");
    if (reports)
      deepStrictEqual(
        reports,
        ids.map((messageId) => ({ code: "delivered", messageId })),
      );
    equal(endpoint.requests.length, mode === "retry" ? 2 : 1, "request count");
    if (mode === "retry")
      equal(endpoint.requests[0]!.body, endpoint.requests[1]!.body, "retry body");
    console.log(`PASS ${label}`);
  } catch (error) {
    throw new Error(`FAIL ${label}`, { cause: error });
  }
}

// The page is on its own origin, so every request is cross-origin. The default settings need a CORS
// preflight; the key in a text/plain body does not.
const settings = {
  default: {},
  "text-plain": { auth: "body", contentType: "text/plain" },
} as const;

await withBrowser(async (_, openApp) => {
  for (const [name, options] of Object.entries(settings))
    for (const mode of modes) {
      const endpoint = await endpointFor(mode);
      try {
        const page = await openApp();
        try {
          const reports = await page.evaluate(
            async ({ url, options, writeKey, userId }) => {
              const module = "/js/browser/src/index.js";
              const { OaeClient } = (await import(
                module
              )) as typeof import("../../browser/src/index.ts");
              const reports: Pick<Report, "code" | "messageId">[] = [];
              const client = new OaeClient({
                url,
                writeKey,
                consent: true,
                flushIntervalMs: 60_000,
                ...options,
                onReport: ({ code, messageId }) => reports.push({ code, messageId }),
              });
              client.identify({ userId });
              client.track({ event: "Example Event" });
              client.page({ name: "Example Page" });
              client.screen({ name: "Example Screen" });
              client.group({ groupId: "example-group" });
              client.alias({ userId, previousId: "example-anonymous" });
              await client.flush();
              await client.close();
              return reports;
            },
            { url: endpoint.url, options, writeKey, userId },
          );
          check(`browser ${name}`, mode, endpoint, reports);
        } finally {
          await page.close();
        }
      } finally {
        await endpoint.close();
      }
    }
});

for (const mode of modes) {
  const endpoint = await endpointFor(mode);
  try {
    const reports: Pick<Report, "code" | "messageId">[] = [];
    const client = new NodeClient({
      url: endpoint.url,
      writeKey,
      flushOnExit: false,
      flushIntervalMs: 60_000,
      onReport: ({ code, messageId }) => reports.push({ code, messageId }),
    });
    client.identify({ userId });
    client.track({ userId, event: "Example Event" });
    client.page({ userId, name: "Example Page" });
    client.screen({ userId, name: "Example Screen" });
    client.group({ userId, groupId: "example-group" });
    client.alias({ userId, previousId: "example-anonymous" });
    await client.flush();
    await client.close();
    check("node", mode, endpoint, reports);
  } finally {
    await endpoint.close();
  }
}

const java = fileURLToPath(new URL("../../../../java/", import.meta.url));
const javaEndpoints: { mode: Mode; endpoint: Endpoint }[] = [];
try {
  for (const mode of modes) javaEndpoints.push({ mode, endpoint: await endpointFor(mode) });
  await new Promise<void>((resolve, reject) => {
    const process = spawn(
      "./mvnw",
      [
        "-B",
        "test",
        "-Dtest=ClientCasesTest#tckClientCases,TckLiveClient",
        "-Dsurefire.failIfNoSpecifiedTests=false",
        "-Doae.tck.report=true",
        ...javaEndpoints.map(({ mode, endpoint }) => `-Doae.tck.${mode}=${endpoint.url}`),
      ],
      { cwd: java, stdio: "inherit" },
    );
    process.on("error", reject);
    process.on("exit", (code, signal) =>
      code === 0 ? resolve() : reject(new Error(`Java TCK failed (${signal ?? code})`)),
    );
  });
  for (const { mode, endpoint } of javaEndpoints) check("java", mode, endpoint);
} finally {
  await Promise.all(javaEndpoints.map(({ endpoint }) => endpoint.close()));
}
