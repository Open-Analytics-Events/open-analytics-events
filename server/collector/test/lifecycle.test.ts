import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it } from "vitest";
import { lockRegistry } from "@openanalyticsevents/server-registry";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const REGISTRY_DIR = join(REPO_ROOT, "registry");
const CLI_PATH = join(REPO_ROOT, "server/collector/src/cli.ts");
const TMP_BASE = join(REPO_ROOT, "work/tmp/collector-lifecycle-test");

function basicAuth(writeKey: string): string {
  return `Basic ${Buffer.from(`${writeKey}:`, "utf8").toString("base64")}`;
}

interface RunningCollector {
  readonly proc: ChildProcess;
  readonly url: string;
  waitForEvent(eventName: string, timeoutMs?: number): Promise<Record<string, unknown>>;
  waitForExit(timeoutMs?: number): Promise<number | null>;
}

async function startCollectorProcess(env: Record<string, string>): Promise<RunningCollector> {
  const proc = spawn(process.execPath, [CLI_PATH], {
    env: { ...process.env, OTEL_SDK_DISABLED: "true", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const events: Record<string, unknown>[] = [];
  const waiters: { name: string; resolve: (ev: Record<string, unknown>) => void }[] = [];

  const rl = createInterface({ input: proc.stdout! });
  rl.on("line", (line) => {
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (typeof parsed.event === "string") {
        const idx = waiters.findIndex((w) => w.name === parsed.event);
        if (idx >= 0) {
          const waiter = waiters.splice(idx, 1)[0]!;
          waiter.resolve(parsed);
        } else {
          events.push(parsed);
        }
      }
    } catch {
      // Ignore non-JSON lines.
    }
  });

  const waitForEvent = (
    eventName: string,
    timeoutMs = 10_000,
  ): Promise<Record<string, unknown>> => {
    const existingIdx = events.findIndex((e) => e.event === eventName);
    if (existingIdx >= 0) {
      return Promise.resolve(events.splice(existingIdx, 1)[0]!);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for collector event "${eventName}"`));
      }, timeoutMs);
      waiters.push({
        name: eventName,
        resolve: (ev) => {
          clearTimeout(timer);
          resolve(ev);
        },
      });
    });
  };

  const waitForExit = (timeoutMs = 10_000): Promise<number | null> => {
    if (proc.exitCode !== null) return Promise.resolve(proc.exitCode);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Timed out waiting for collector process to exit"));
      }, timeoutMs);
      proc.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
  };

  const listening = await waitForEvent("listening");
  const url = String(listening.url);
  return { proc, url, waitForEvent, waitForExit };
}

describe("Lifecycle: SIGHUP reload (C15), SIGTERM drain (C16)", () => {
  const activeProcs: ChildProcess[] = [];

  afterEach(() => {
    while (activeProcs.length > 0) {
      const p = activeProcs.pop()!;
      if (p.exitCode === null) {
        p.kill("SIGKILL");
      }
    }
  });

  it("C15: SIGHUP reloads a new event without restart and keeps previous config on broken schema or sources", async () => {
    const workDir = join(TMP_BASE, "c15");
    rmSync(workDir, { recursive: true, force: true });
    mkdirSync(workDir, { recursive: true });

    const regDir = join(workDir, "registry");
    cpSync(REGISTRY_DIR, regDir, { recursive: true });
    const ndjsonPath = join(workDir, "out.ndjson");
    const sourcesPath = join(workDir, "sources.yaml");
    writeFileSync(
      sourcesPath,
      [
        "sinks:",
        "  - name: file",
        "    type: ndjson",
        "    required: true",
        "    options:",
        `      path: ${JSON.stringify(ndjsonPath)}`,
        "sources:",
        "  - id: web-main",
        "    write_key_env: OAE_KEY_WEB_MAIN",
        "    unplanned_mode: reject",
        "    pii_action: hash",
        "    keep_ip: false",
      ].join("\n"),
      "utf8",
    );

    const collector = await startCollectorProcess({
      OAE_PORT: "0",
      OAE_REGISTRY_DIR: regDir,
      OAE_SOURCES_FILE: sourcesPath,
      OAE_PARTITION_SECRET: "test-secret",
      OAE_PII_SECRET: "test-pii-secret",
      OAE_KEY_WEB_MAIN: "wk_c15",
    });
    activeProcs.push(collector.proc);

    try {
      // 1. Before reload: "Button Clicked" is unplanned -> 422.
      const r1 = await fetch(`${collector.url}/v1/track`, {
        method: "POST",
        headers: { authorization: basicAuth("wk_c15"), "content-type": "application/json" },
        body: JSON.stringify({
          type: "track",
          userId: "u_1",
          event: "Button Clicked",
          properties: { label: "Buy" },
        }),
      });
      expect(r1.status).toBe(422);

      // 2. Add "Button Clicked" to the registry and send SIGHUP.
      const btnDir = join(regDir, "events/track/button_clicked");
      mkdirSync(btnDir, { recursive: true });
      writeFileSync(
        join(btnDir, "1.0.0.json"),
        JSON.stringify({
          $schema: "https://json-schema.org/draft/2020-12/schema",
          type: "object",
          properties: {
            properties: {
              type: "object",
              properties: { label: { type: "string" } },
              required: ["label"],
            },
          },
          required: ["properties"],
        }),
        "utf8",
      );
      const planPath = join(regDir, "plan.yaml");
      const currentPlan = readFileSync(planPath, "utf8");
      writeFileSync(
        planPath,
        [
          currentPlan.trimEnd(),
          "  - name: Button Clicked",
          "    call: track",
          "    owner: team-web",
          "    versions:",
          "      - { version: 1.0.0, status: active }",
          "",
        ].join("\n"),
        "utf8",
      );
      lockRegistry(regDir);

      collector.proc.kill("SIGHUP");
      await collector.waitForEvent("reloaded");

      // 3. After reload: "Button Clicked" is accepted -> 200.
      const r2 = await fetch(`${collector.url}/v1/track`, {
        method: "POST",
        headers: { authorization: basicAuth("wk_c15"), "content-type": "application/json" },
        body: JSON.stringify({
          type: "track",
          userId: "u_1",
          messageId: "c15-1",
          event: "Button Clicked",
          properties: { label: "Buy" },
        }),
      });
      expect(r2.status).toBe(200);

      // 4. A schema that matches its lock entry but does not compile -> reload fails.
      const validSchema = readFileSync(join(btnDir, "1.0.0.json"), "utf8");
      const validLock = readFileSync(join(regDir, "registry.lock"), "utf8");
      writeFileSync(join(btnDir, "1.0.0.json"), "{ not valid json", "utf8");
      rmSync(join(regDir, "registry.lock"));
      lockRegistry(regDir);
      collector.proc.kill("SIGHUP");
      const compileFailure = await collector.waitForEvent("reload_failed");
      expect(String(compileFailure.error)).toContain("JSON");
      writeFileSync(join(regDir, "registry.lock"), validLock, "utf8");

      // Tamper with a published schema without updating registry.lock and send SIGHUP ->
      // reload fails the lock check, previous registry keeps serving.
      writeFileSync(join(btnDir, "1.0.0.json"), `${validSchema}\n`, "utf8");
      collector.proc.kill("SIGHUP");
      const lockFailure = await collector.waitForEvent("reload_failed");
      expect(String(lockFailure.error)).toContain("registry.lock");

      const r3 = await fetch(`${collector.url}/v1/track`, {
        method: "POST",
        headers: { authorization: basicAuth("wk_c15"), "content-type": "application/json" },
        body: JSON.stringify({
          type: "track",
          userId: "u_1",
          messageId: "c15-2",
          event: "Button Clicked",
          properties: { label: "Checkout" },
        }),
      });
      expect(r3.status).toBe(200);

      // 5. Break sources.yaml and send SIGHUP -> reload fails, previous sources keep serving.
      // The schema is valid again, so only the sources file can make this reload fail.
      writeFileSync(join(btnDir, "1.0.0.json"), validSchema, "utf8");
      writeFileSync(sourcesPath, "sources: not-an-array\n", "utf8");
      collector.proc.kill("SIGHUP");
      const sourcesFailure = await collector.waitForEvent("reload_failed");
      expect(String(sourcesFailure.error)).toContain("sources must be an array");

      const r4 = await fetch(`${collector.url}/v1/track`, {
        method: "POST",
        headers: { authorization: basicAuth("wk_c15"), "content-type": "application/json" },
        body: JSON.stringify({
          type: "track",
          userId: "u_1",
          messageId: "c15-3",
          event: "Button Clicked",
          properties: { label: "Confirm" },
        }),
      });
      expect(r4.status).toBe(200);

      collector.proc.kill("SIGTERM");
      const code = await collector.waitForExit();
      expect(code).toBe(0);

      const lines = readFileSync(ndjsonPath, "utf8").trim().split("\n");
      expect(lines).toHaveLength(3);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("refuses to start with a byte limit that is not a positive integer", async () => {
    const proc = spawn(process.execPath, [CLI_PATH], {
      env: {
        ...process.env,
        OAE_PARTITION_SECRET: "test-secret",
        OAE_PII_SECRET: "test-pii-secret",
        OAE_MAX_REQUEST_BYTES: "1MB",
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    activeProcs.push(proc);
    let stderr = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    const code = await new Promise((done) => proc.once("close", done));
    expect(code).toBe(1);
    expect(stderr).toContain("OAE_MAX_REQUEST_BYTES must be a positive integer");
  });

  it("C16: SIGTERM lets an in-flight request finish and flushes sinks before exiting 0", async () => {
    const workDir = join(TMP_BASE, "c16");
    rmSync(workDir, { recursive: true, force: true });
    mkdirSync(workDir, { recursive: true });

    let sinkReceived!: () => void;
    const sinkReceivedPromise = new Promise<void>((resolve) => {
      sinkReceived = resolve;
    });
    let releaseSink!: () => void;
    const sinkReleasePromise = new Promise<void>((resolve) => {
      releaseSink = resolve;
    });
    const deliveredBodies: string[] = [];

    const slowSinkServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        deliveredBodies.push(Buffer.concat(chunks).toString("utf8"));
        sinkReceived();
        void sinkReleasePromise.then(() => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        });
      });
    });

    await new Promise<void>((resolve) => slowSinkServer.listen(0, "127.0.0.1", resolve));
    const addr = slowSinkServer.address();
    if (!addr || typeof addr === "string") throw new Error("No sink port");
    const sinkUrl = `http://127.0.0.1:${addr.port}/events`;

    const sourcesPath = join(workDir, "sources.yaml");
    writeFileSync(
      sourcesPath,
      [
        "sinks:",
        "  - name: slow-http",
        "    type: http",
        "    required: true",
        "    options:",
        `      url: ${JSON.stringify(sinkUrl)}`,
        "sources:",
        "  - id: web-main",
        "    write_key_env: OAE_KEY_WEB_MAIN",
        "    unplanned_mode: allow",
        "    pii_action: hash",
        "    keep_ip: false",
      ].join("\n"),
      "utf8",
    );

    const collector = await startCollectorProcess({
      OAE_PORT: "0",
      OAE_REGISTRY_DIR: REGISTRY_DIR,
      OAE_SOURCES_FILE: sourcesPath,
      OAE_PARTITION_SECRET: "test-secret",
      OAE_PII_SECRET: "test-pii-secret",
      OAE_KEY_WEB_MAIN: "wk_c16",
    });
    activeProcs.push(collector.proc);

    try {
      // Start an in-flight request.
      const responsePromise = fetch(`${collector.url}/v1/identify`, {
        method: "POST",
        headers: { authorization: basicAuth("wk_c16"), "content-type": "application/json" },
        body: JSON.stringify({ type: "identify", userId: "u_drain", messageId: "c16-1" }),
      });

      // Wait until the collector is actively publishing to the slow sink, then send SIGTERM.
      await sinkReceivedPromise;
      collector.proc.kill("SIGTERM");

      // Release the sink after a brief delay; the in-flight request must finish with 200.
      await new Promise((r) => setTimeout(r, 50));
      releaseSink();

      const res = await responsePromise;
      expect(res.status).toBe(200);
      expect(deliveredBodies).toHaveLength(1);

      const exitCode = await collector.waitForExit();
      expect(exitCode).toBe(0);
    } finally {
      await new Promise<void>((resolve) => slowSinkServer.close(() => resolve()));
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
