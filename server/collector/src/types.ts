import type { OaeCloudEvent } from "@openanalyticsevents/server-core";
import type { CompiledRegistry } from "@openanalyticsevents/server-registry";
import type { DedupStore } from "./stages/stage9-dedup.ts";
import type { RetryOptions } from "./stages/stage10-publish.ts";

export type PiiAction = "hash" | "drop" | "allow";
export type UnplannedMode = "reject" | "quarantine" | "allow";

export interface Sink {
  readonly name: string;
  readonly required: boolean;
  readonly deadLetter?: boolean;
  publish(events: readonly OaeCloudEvent[], signal: AbortSignal): Promise<void>;
  checkReady?(signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

export interface SinkConfig {
  readonly name: string;
  readonly type: "ndjson" | "http" | (string & {});
  readonly required: boolean;
  readonly deadLetter: boolean;
  readonly options: Readonly<Record<string, unknown>>;
}

export interface SourceConfig {
  readonly id: string;
  readonly writeKey: string;
  readonly allowedOrigins: readonly string[];
  readonly unplannedMode: UnplannedMode;
  readonly piiAction: PiiAction;
  readonly keepIp: boolean;
  readonly dlqOnReject: boolean;
  /** Names of sinks this source publishes to; undefined means all configured sinks. */
  readonly sinks?: readonly string[];
}

export interface SourcesDocument {
  readonly sources: readonly SourceConfig[];
  readonly sinks: readonly SinkConfig[];
}

export interface ProblemError {
  readonly pointer: string;
  readonly message: string;
}

export interface ProblemDetails {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly code: string;
  readonly detail?: string;
  readonly errors?: readonly ProblemError[];
}

export interface CollectorLoggerStream {
  write(msg: string): void;
}

export interface CollectorAppOptions {
  readonly registry: CompiledRegistry | null;
  readonly sources: readonly SourceConfig[];
  readonly sinks?: readonly Sink[];
  readonly partitionSecret: string;
  readonly piiSecret?: string;
  readonly maxMessageBytes?: number;
  readonly maxRequestBytes?: number;
  readonly readinessCacheMs?: number;
  readonly headersTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly keepAliveTimeoutMs?: number;
  readonly now?: () => Date;
  readonly generateId?: () => string;
  readonly retry?: RetryOptions;
  readonly optionalQueueCapacity?: number;
  readonly dedupStore?: DedupStore;
  readonly dedupTtlMs?: number;
  readonly logger?: boolean | { readonly stream: CollectorLoggerStream; readonly level?: string };
}

export const DEFAULT_MAX_MESSAGE_BYTES = 32_768;
export const DEFAULT_MAX_REQUEST_BYTES = 512_000;
export const DEFAULT_READINESS_CACHE_MS = 5_000;
export const DEFAULT_HEADERS_TIMEOUT_MS = 10_000;
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_KEEP_ALIVE_TIMEOUT_MS = 65_000;
