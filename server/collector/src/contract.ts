import type { CompiledRegistry } from "@openanalyticsevents/server-registry";
import type { PublishStats } from "./stages/stage10-publish.ts";
import type { Sink, SourceConfig } from "./types.ts";

export interface CollectorRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: Buffer;
  readonly remoteAddress?: string;
}

export interface CollectorResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
}

export type CollectorHandler = (request: CollectorRequest) => Promise<CollectorResponse>;

export interface ListenOptions {
  readonly host?: string;
  readonly port?: number;
}

export interface CollectorReloadUpdate {
  readonly registry?: CompiledRegistry | null;
  readonly sources?: readonly SourceConfig[];
  readonly sinks?: readonly Sink[];
}

export interface CollectorApp {
  readonly handle: CollectorHandler;
  readonly stats: PublishStats;
  listen(options?: ListenOptions): Promise<string>;
  reload(update: CollectorReloadUpdate): Promise<void>;
  close(): Promise<void>;
}
