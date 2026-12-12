import re,sys
def sub(path, old, new, count=1):
    s=open(path).read()
    assert s.count(old)==count, (path, old[:60], s.count(old))
    open(path,'w').write(s.replace(old,new))

p='src/sinks/http.ts'
sub(p,'  readonly contentMode?: HttpSinkContentMode;\n','''  readonly contentMode?: HttpSinkContentMode;
  /** Limit for one HTTP request to the sink (default 5000 ms). */
  readonly timeoutMs?: number;
''')
sub(p,'function encodeCeHeader','''export const DEFAULT_HTTP_SINK_TIMEOUT_MS = 5_000;

function encodeCeHeader''')
sub(p,'      out += encodeURIComponent(ch);\n','''      // A lone surrogate becomes U+FFFD: encodeURIComponent would throw on it.
      out += encodeURIComponent(Buffer.from(ch, "utf8").toString("utf8"));
''')
sub(p,'  return {\n    name: options.name,','''  const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_SINK_TIMEOUT_MS;

  async function post(
    headers: Record<string, string>,
    body: string,
    signal: AbortSignal,
  ): Promise<void> {
    const response = await fetch(options.url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
    // Release the connection; the body is not used.
    await response.body?.cancel();
    if (!response.ok) {
      throw new Error(`HTTP sink "${options.name}" failed with status ${response.status}`);
    }
  }

  return {
    name: options.name,''')
s=open(p).read()
a=s.index('        for (const event of events) {'); b=s.index('        return;\n      }\n\n      const isBatch',a)
s=s[:a]+'''        for (const event of events) {
          await post(
            buildBinaryHeaders(event, options.headers),
            stringifyJsonLossless(event.data),
            signal,
          );
        }
'''+s[b:]
a=s.index('      const response = await fetch(options.url, {\n        method: "POST",\n        headers: {')
m=re.search(r'      const response = await fetch\(options\.url, \{.*?\n      if \(!response\.ok\) \{\n.*?\n      \}\n',s[a:],re.S)
block=m.group(0)
hdr=re.search(r'headers: (\{.*?\n        \}),\n        body',block,re.S)
bod=re.search(r'body(?:: (.*?))?,\n        signal',block,re.S)
new='      await post(\n        %s,\n        %s,\n        signal,\n      );\n'%(hdr.group(1), bod.group(1) or 'body')
s=s[:a]+new+s[a+len(block):]
open(p,'w').write(s)

p='src/sinks/factory.ts'
sub(p,'      sinks.push(\n        createHttpSink({','''      const timeoutMs = cfg.options.timeout_ms;
      if (timeoutMs !== undefined && !(Number.isInteger(timeoutMs) && (timeoutMs as number) > 0)) {
        throw new Error(`sink "${cfg.name}": timeout_ms must be a positive integer`);
      }
      sinks.push(
        createHttpSink({''')
sub(p,'          ...(headers !== undefined ? { headers } : {}),\n','''          ...(headers !== undefined ? { headers } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs: timeoutMs as number } : {}),
''')

p='src/stages/stage10-publish.ts'
s=open(p).read()
a=s.index('interface QueuedOptionalPublish'); b=s.index('export interface OptionalSinkQueueOptions')
s=s[:a]+s[b:]
a=s.index('/**\n * Bounded background queue'); b=s.index('/**\n * Stage 10:',a)
s=s[:a]+'''interface SinkLane {
  readonly batches: (readonly OaeCloudEvent[])[];
  done: Promise<void> | null;
}

/**
 * Bounded background queues for optional sinks, one per sink, so a slow sink delays no other.
 * Enqueueing never blocks the HTTP response; when a sink's queue is full, its batch is dropped
 * and counted in `stats.optionalDropped`.
 */
export class OptionalSinkQueue {
  readonly #capacity: number;
  readonly #retry: RetryOptions;
  readonly #stats: PublishStats;
  readonly #onError: ((sinkName: string) => void) | undefined;
  readonly #lanes = new Map<Sink, SinkLane>();

  constructor(options: OptionalSinkQueueOptions) {
    this.#capacity = options.capacity ?? DEFAULT_OPTIONAL_QUEUE_CAPACITY;
    this.#retry = options.retry ?? {};
    this.#stats = options.stats;
    this.#onError = options.onError;
  }

  /** Batches waiting, over all sinks; the ones being published do not count. */
  get size(): number {
    let total = 0;
    for (const lane of this.#lanes.values()) total += lane.batches.length;
    return total;
  }

  enqueue(sink: Sink, events: readonly OaeCloudEvent[]): boolean {
    let lane = this.#lanes.get(sink);
    if (!lane) {
      lane = { batches: [], done: null };
      this.#lanes.set(sink, lane);
    }
    if (lane.batches.length >= this.#capacity) {
      this.#stats.optionalDropped += events.length;
      return false;
    }
    lane.batches.push(events);
    lane.done ??= this.#pump(sink, lane);
    return true;
  }

  /** Resolves when nothing is queued or being published. */
  async drain(): Promise<void> {
    let busy = this.#running();
    while (busy.length > 0) {
      await Promise.all(busy);
      busy = this.#running();
    }
  }

  #running(): Promise<void>[] {
    return [...this.#lanes.values()].flatMap((lane) => (lane.done ? [lane.done] : []));
  }

  async #pump(sink: Sink, lane: SinkLane): Promise<void> {
    // Yield first, so `lane.done` is assigned before this function can clear it.
    await Promise.resolve();
    let events = lane.batches.shift();
    while (events) {
      try {
        await publishWithRetry(sink, events, new AbortController().signal, this.#retry);
      } catch {
        this.#stats.optionalFailed += events.length;
        this.#onError?.(sink.name);
      }
      events = lane.batches.shift();
    }
    lane.done = null;
  }
}

'''+s[b:]
open(p,'w').write(s)

p='src/stages/stage9-dedup.ts'
s=open(p).read()
a=s.index('  #evict(nowMs'); b=s.index('  close(): void {',a)
s=s[:a]+'''  // With one TTL, insertion order is expiry order: only the oldest entries need a look.
  #evict(nowMs: number): void {
    for (const [key, expiresAt] of this.#entries) {
      if (nowMs < expiresAt && this.#entries.size <= this.#maxEntries) break;
      this.#entries.delete(key);
    }
  }

'''+s[b:]
s=s.replace('''
    if (this.#entries.size > this.#maxEntries) {
      this.#evict(nowMs);
    }''','''    this.#evict(nowMs);''')
open(p,'w').write(s)

p='src/handler.ts'
sub(p,'export function createCollectorHandler','''/** The sinks and optional queue that requests use until a reload replaces them. */
interface SinkGeneration {
  readonly sinks: readonly Sink[];
  readonly queue: OptionalSinkQueue;
  inFlight: number;
  onIdle: (() => void) | null;
}

export function createCollectorHandler''')
sub(p,'  let currentSinks: readonly Sink[] = options.sinks ?? [];\n','')
sub(p,'  let optionalQueue = createOptionalQueue();\n','''  function createGeneration(sinks: readonly Sink[]): SinkGeneration {
    return { sinks, queue: createOptionalQueue(), inFlight: 0, onIdle: null };
  }

  let current = createGeneration(options.sinks ?? []);
  // Settles when every replaced generation is drained and its sinks are closed.
  let retired: Promise<void> = Promise.resolve();
''')
sub(p,'warnQuarantineWithoutDlq(currentSources, currentSinks);\n\n  let cachedReady','warnQuarantineWithoutDlq(currentSources, current.sinks);\n\n  let cachedReady')
sub(p,'const requiredSinks = currentSinks.filter','const requiredSinks = current.sinks.filter')
sub(p,'    const activeSinks = currentSinks;\n    const activeOptionalQueue = optionalQueue;\n','''    const { sinks: activeSinks, queue: activeOptionalQueue } = generation;
''')
sub(p,'res = await route(req);','''res = await route(req, generation);''')
sub(p,'''    let res: CollectorResponse;
    try {''','''    let res: CollectorResponse;
    const generation = current;
    generation.inFlight += 1;
    try {''')
sub(p,'''        code: "internal_error",
      });
    }
    const durationMs''','''        code: "internal_error",
      });
    } finally {
      generation.inFlight -= 1;
      if (generation.inFlight === 0) generation.onIdle?.();
    }
    const durationMs''')
sub(p,'async function route(req: CollectorRequest)','''async function route(
    req: CollectorRequest,
    generation: SinkGeneration,
  )''')
sub(p,'return handleIngest(req, ingestCall);','return handleIngest(req, ingestCall, generation);')
s=open(p).read()
s,n=re.subn(r'(async function handleIngest\(\s*req: CollectorRequest,\s*\w+: [\w]+),?(\s*\): Promise<CollectorResponse>)',r'\1,\n    generation: SinkGeneration,\2',s); assert n==1
a=s.index('  async function reload(update'); b=s.index('  return {\n    handle,\n    stats,',a)
s=s[:a]+'''  async function retire(generation: SinkGeneration): Promise<void> {
    if (generation.inFlight > 0) {
      await new Promise<void>((resolve) => {
        generation.onIdle = resolve;
      });
    }
    await generation.queue.drain();
  }

  async function closeSinks(sinks: readonly Sink[]): Promise<void> {
    for (const sink of sinks) {
      try {
        await sink.close();
      } catch {
        logger.warn({ sink: sink.name }, "sink close failed");
      }
    }
  }

  function reload(update: CollectorReloadUpdate): Promise<void> {
    if (update.registry !== undefined) {
      currentRegistry = update.registry;
    }
    if (update.sources !== undefined) {
      currentSources = update.sources;
    }
    cachedReady = null;

    if (update.sinks !== undefined) {
      const previous = current;
      current = createGeneration(update.sinks);
      const drained = retire(previous);
      retired = Promise.all([retired, drained]).then(() =>
        closeSinks(previous.sinks.filter((sink) => !current.sinks.includes(sink))),
      );
    }
    warnQuarantineWithoutDlq(currentSources, current.sinks);
    return retired;
  }

  async function drainAndCloseSinks(): Promise<void> {
    await retired;
    await retire(current);
    await closeSinks(current.sinks);
  }

'''+s[b:]
open(p,'w').write(s)

p='src/cli.ts'
sub(p,'''function''' if False else 'const SHUTDOWN_TIMEOUT_MS = 30_000;\n','''const SHUTDOWN_TIMEOUT_MS = 30_000;

function positiveInteger(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, not "${raw}"`);
  }
  return value;
}
''')
s=open(p).read()
a=s.index('  const port = env.OAE_PORT'); b=s.index('  const registryDir')
s=s[:a]+'''  // Port 0 asks the system for a free port.
  const port = env.OAE_PORT === "0" ? 0 : positiveInteger("OAE_PORT", env.OAE_PORT, 8080);
'''+s[b:]
a=s.index('  const maxMessageBytes'); b=s.index('  const registry = loadRegistry')
s=s[:a]+'''  const maxMessageBytes = positiveInteger(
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

'''+s[b:]
a=s.index('  const url = await app.listen'); b=s.index('  let shuttingDown = false;')
s=s[:a]+'''  const url = await app.listen({ host, port });

  // A SIGHUP that arrives during a reload runs another one afterwards, so no change is missed.
  let reloading = false;
  let reloadAgain = false;
  const reloadOnce = async (): Promise<void> => {
    try {
      const nextRegistry = loadRegistry(registryDir);
      const nextDoc = loadSources(sourcesFile, env);
      const nextSinks = buildSinksFromConfig(nextDoc.sinks);
      // The new configuration serves at once; the promise settles when the old sinks are closed.
      await app.reload({ registry: nextRegistry, sources: nextDoc.sources, sinks: nextSinks });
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

'''+s[b:]
s=s.replace('''  process.on("SIGHUP", onSighup);
  process.on("SIGTERM", () => onShutdown("SIGTERM"));
  process.on("SIGINT", () => onShutdown("SIGINT"));
''','''  process.on("SIGHUP", onSighup);
  process.on("SIGTERM", () => onShutdown("SIGTERM"));
  process.on("SIGINT", () => onShutdown("SIGINT"));

  // A single structured line on stdout, after the signal handlers: supervisors and tests read the URL.
  process.stdout.write(`${JSON.stringify({ event: "listening", url })}\\n`);
''')
open(p,'w').write(s)

p='src/index.ts'
sub(p,'export { createHttpSink, ','export {\n  createHttpSink,\n  DEFAULT_HTTP_SINK_TIMEOUT_MS,\n  ')
