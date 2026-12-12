import { createNodeHttpAdapter } from "./adapters/node-http.ts";
import type { CollectorApp, CollectorReloadUpdate, ListenOptions } from "./contract.ts";
import { createCollectorHandler } from "./handler.ts";
import type { CollectorAppOptions } from "./types.ts";

export function createCollectorApp(options: CollectorAppOptions): CollectorApp {
  const { handle, stats, reload, drainAndCloseSinks } = createCollectorHandler(options);
  const adapter = createNodeHttpAdapter(handle, {
    ...(options.maxRequestBytes !== undefined ? { maxRequestBytes: options.maxRequestBytes } : {}),
    ...(options.headersTimeoutMs !== undefined
      ? { headersTimeoutMs: options.headersTimeoutMs }
      : {}),
    ...(options.requestTimeoutMs !== undefined
      ? { requestTimeoutMs: options.requestTimeoutMs }
      : {}),
    ...(options.keepAliveTimeoutMs !== undefined
      ? { keepAliveTimeoutMs: options.keepAliveTimeoutMs }
      : {}),
  });

  return {
    handle,
    stats,
    listen(listenOptions?: ListenOptions): Promise<string> {
      return adapter.listen(listenOptions);
    },
    reload(update: CollectorReloadUpdate): Promise<void> {
      return reload(update);
    },
    async close(): Promise<void> {
      await adapter.close();
      await drainAndCloseSinks();
    },
  };
}
