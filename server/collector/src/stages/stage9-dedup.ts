export const DEFAULT_DEDUP_TTL_MS = 24 * 60 * 60 * 1000; // 24h
export const DEFAULT_DEDUP_MAX_ENTRIES = 100_000;

export interface DedupStore {
  has(source: string, id: string): Promise<boolean> | boolean;
  record(source: string, id: string): Promise<void> | void;
  close?(): Promise<void> | void;
}

export interface MemoryDedupStoreOptions {
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly now?: () => Date;
}

/**
 * In-memory `(source, id)` deduplication store with TTL expiry.
 *
 * Note: concurrent copies of the same `(source, id)` in flight at the same time may both be
 * published; a key is recorded only after every required sink accepts the publish.
 */
export class MemoryDedupStore implements DedupStore {
  readonly #ttlMs: number;
  readonly #maxEntries: number;
  readonly #now: () => Date;
  readonly #entries = new Map<string, number>();

  constructor(options: MemoryDedupStoreOptions = {}) {
    this.#ttlMs = options.ttlMs ?? DEFAULT_DEDUP_TTL_MS;
    this.#maxEntries = options.maxEntries ?? DEFAULT_DEDUP_MAX_ENTRIES;
    this.#now = options.now ?? (() => new Date());
  }

  get size(): number {
    return this.#entries.size;
  }

  #key(source: string, id: string): string {
    return `${source}\0${id}`;
  }

  has(source: string, id: string): boolean {
    const key = this.#key(source, id);
    const expiresAt = this.#entries.get(key);
    if (expiresAt === undefined) return false;
    if (this.#now().getTime() >= expiresAt) {
      this.#entries.delete(key);
      return false;
    }
    return true;
  }

  record(source: string, id: string): void {
    const nowMs = this.#now().getTime();
    const key = this.#key(source, id);
    this.#entries.delete(key);
    this.#entries.set(key, nowMs + this.#ttlMs);
    this.#evict(nowMs);
  }

  // With one TTL, insertion order is expiry order: only the oldest entries need a look.
  #evict(nowMs: number): void {
    for (const [key, expiresAt] of this.#entries) {
      if (nowMs < expiresAt && this.#entries.size <= this.#maxEntries) break;
      this.#entries.delete(key);
    }
  }

  close(): void {
    this.#entries.clear();
  }
}

export function parseDurationMs(raw: string): number {
  const match = /^(\d+)(ms|s|m|h|d)$/.exec(raw.trim());
  if (!match) {
    throw new Error(`Invalid duration "${raw}" (expected e.g. 500ms, 30s, 5m, 24h, 7d)`);
  }
  const value = Number(match[1]);
  switch (match[2]) {
    case "ms":
      return value;
    case "s":
      return value * 1000;
    case "m":
      return value * 60 * 1000;
    case "h":
      return value * 60 * 60 * 1000;
    case "d":
      return value * 24 * 60 * 60 * 1000;
    default:
      throw new Error(`Unsupported duration unit "${match[2]}"`);
  }
}
