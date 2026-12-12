import { loadRegistry } from "@openanalyticsevents/server-registry";
import { createCollectorApp } from "./app.ts";
import { createCollectorLogger } from "./logger.ts";
import { buildSinksFromConfig } from "./sinks/factory.ts";
import { startCollectorTelemetry } from "./telemetry.ts";
import { loadSources } from "./sources.ts";
import { DEFAULT_DEDUP_TTL_MS, parseDurationMs } from "./stages/stage9-dedup.ts";
import { DEFAULT_MAX_MESSAGE_BYTES, DEFAULT_MAX_REQUEST_BYTES } from "./types.ts";

const SHUTDOWN_TIMEOUT_MS = 30_000;

function positiveInteger(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, not "${raw}"`);
  }
  return value;
}

export async function runCollectorCli(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<void> {
  const logger = createCollectorLogger(true);
  const telemetry = startCollectorTelemetry(env);
  const host = env.OAE_HOST ?? "127.0.0.1";
  // Port 0 asks the system for a free port.
  const port = env.OAE_PORT === "0" ? 0 : positiveInteger("OAE_PORT", env.OAE_PORT, 8080);
  const registryDir = env.OAE_REGISTRY_DIR ?? "./registry";
  const sourcesFile = env.OAE_SOURCES_FILE ?? "./sources.yaml";
  const partitionSecret = env.OAE_PARTITION_SECRET;
  if (!partitionSecret) {
    throw new Error("OAE_PARTITION_SECRET is required");
  }
  const dedupTtlMs =
    env.OAE_DEDUP_TTL !== undefined ? parseDurationMs(env.OAE_DEDUP_TTL) : DEFAULT_DEDUP_TTL_MS;
  const maxMessageBytes = positiveInteger(
    "OAE_MAX_MESSAGE_BYTES",
    env.OAE_MAX_MESSAGE_BYTES,
    DEFAULT_MAX_MESSAGE_BYTES,
  );
  const maxRequestBytes = positiveInteger(
    "OAE_MAX_REQUEST_BYTES",
    env.OAE_MAX_REQUEST_BYTES,
    DEFAULT_MAX_REQUEST_BYTES,
  );
  const dedupStoreKind = env.OAE_DEDUP_STORE ?? "memory";
  if (dedupStoreKind !== "memory") {
    throw new Error(`OAE_DEDUP_STORE "${dedupStoreKind}" is not supported; use "memory"`);
  }

  const registry = loadRegistry(registryDir);
  const sourcesDoc = loadSources(sourcesFile, env);
  const piiSecret = env.OAE_PII_SECRET;
  const sinks = buildSinksFromConfig(sourcesDoc.sinks);

  const app = createCollectorApp({
    registry,
    sources: sourcesDoc.sources,
    sinks,
    partitionSecret,
    ...(piiSecret !== undefined ? { piiSecret } : {}),
    dedupTtlMs,
    maxMessageBytes,
    maxRequestBytes,
    logger: true,
  });

  const url = await app.listen({ host, port });

  // A SIGHUP that arrives during a reload runs another one afterwards, so no change is missed.
  let reloading = false;
  let reloadAgain = false;
  const reloadOnce = async (): Promise<void> => {
    try {
      const nextRegistry = loadRegistry(registryDir);
      const nextDoc = loadSources(sourcesFile, env);
      const nextSinks = buildSinksFromConfig(nextDoc.sinks);
      // The new configuration serves at once; the promise settles when the old sinks are closed.
      await app.reload({
        registry: nextRegistry,
        sources: nextDoc.sources,
        sinks: nextSinks,
      });
      logger.info({ event: "reloaded" }, "reloaded registry and sources");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(
        { event: "reload_failed", error: message },
        "reload failed; keeping previous configuration",
      );
    }
  };
  const onSighup = () => {
    if (reloading) {
      reloadAgain = true;
      return;
    }
    reloading = true;
    void (async () => {
      do {
        reloadAgain = false;
        await reloadOnce();
      } while (reloadAgain);
      reloading = false;
    })();
  };

  let shuttingDown = false;
  const onShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "shutting down collector");
    const forceTimer = setTimeout(() => {
      logger.error({ signal }, "forced exit after shutdown timeout");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceTimer.unref();

    void app
      .close()
      .then(async () => {
        // An unreachable telemetry endpoint must not turn a clean shutdown into a failed one.
        await telemetry.shutdown().catch(() => logger.warn("telemetry export failed at shutdown"));
        clearTimeout(forceTimer);
        process.exit(0);
      })
      .catch((err: unknown) => {
        clearTimeout(forceTimer);
        const message = err instanceof Error ? err.message : String(err);
        logger.error({ error: message }, "error during shutdown");
        process.exit(1);
      });
  };

  process.on("SIGHUP", onSighup);
  process.on("SIGTERM", () => onShutdown("SIGTERM"));
  process.on("SIGINT", () => onShutdown("SIGINT"));

  // One structured line on stdout, after the signal handlers: supervisors and tests read the URL.
  process.stdout.write(`${JSON.stringify({ event: "listening", url })}\n`);
}

const isDirectRun =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("/cli.ts") || process.argv[1].endsWith("/cli.js"));

if (isDirectRun) {
  runCollectorCli().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`collector failed to start: ${message}\n`);
    process.exit(1);
  });
}
