import {
  stringifyJsonLossless,
  type CoreCallType,
  type OaeCloudEvent,
  isValidTraceparent,
} from "@openanalyticsevents/server-core";
import type { RegistryPrivacyPolicy } from "@openanalyticsevents/server-registry";
import type {
  CollectorHandler,
  CollectorReloadUpdate,
  CollectorRequest,
  CollectorResponse,
} from "./contract.ts";
import { createCollectorLogger, stripQuery, type CollectorLogger } from "./logger.ts";
import { isAcceptedContentType, parseIngestBody } from "./stages/stage1-body.ts";
import { authenticateSource } from "./stages/stage2-auth.ts";
import { checkOrigin, isPreflightOriginAllowed } from "./stages/stage3-origin.ts";
import {
  validateBatchItemShape,
  validateBatchWrapper,
  validateSingleCallShape,
} from "./stages/stage4-shape.ts";
import { normalizeMessage } from "./stages/stage5-normalize.ts";
import { resolveEventType } from "./stages/stage6-resolve.ts";
import { validateEventSchema } from "./stages/stage7-schema.ts";
import { applyPrivacy } from "./stages/stage8-privacy.ts";
import {
  increment,
  requestParentContext,
  setRequestAttributes,
  withRequestSpan,
} from "./telemetry.ts";
import { MemoryDedupStore, type DedupStore } from "./stages/stage9-dedup.ts";
import {
  OptionalSinkQueue,
  publishEvents,
  sinksForSource,
  type PublishItem,
  type PublishStats,
} from "./stages/stage10-publish.ts";
import {
  DEFAULT_MAX_MESSAGE_BYTES,
  DEFAULT_MAX_REQUEST_BYTES,
  DEFAULT_READINESS_CACHE_MS,
  type CollectorAppOptions,
  type ProblemDetails,
  type Sink,
} from "./types.ts";

const INGEST_ROUTES: Readonly<Record<string, CoreCallType | "batch">> = {
  "/v1/identify": "identify",
  "/v1/track": "track",
  "/v1/page": "page",
  "/v1/screen": "screen",
  "/v1/group": "group",
  "/v1/alias": "alias",
  "/v1/batch": "batch",
};

function getHeader(
  headers: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  const direct = headers[name];
  if (direct !== undefined) return direct;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): CollectorResponse {
  return {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
    body: Buffer.from(JSON.stringify(body), "utf8"),
  };
}

function problemResponse(
  problem: ProblemDetails,
  extraHeaders?: Record<string, string>,
): CollectorResponse {
  return {
    status: problem.status,
    headers: {
      "content-type": "application/problem+json",
      ...extraHeaders,
    },
    body: Buffer.from(JSON.stringify(problem), "utf8"),
  };
}

export function payloadTooLargeResponse(maxRequestBytes: number): CollectorResponse {
  return problemResponse({
    type: "about:blank",
    title: "Payload Too Large",
    status: 413,
    code: "payload_too_large",
    detail: `Request body exceeds limit of ${maxRequestBytes} bytes`,
  });
}

function corsHeaders(origin: string): Record<string, string> {
  return {
    "access-control-allow-origin": origin,
    "access-control-expose-headers": "Retry-After",
    vary: "Origin",
  };
}

export interface CollectorHandlerBundle {
  readonly handle: CollectorHandler;
  readonly stats: PublishStats;
  readonly logger: CollectorLogger;
  reload(update: CollectorReloadUpdate): Promise<void>;
  drainAndCloseSinks(): Promise<void>;
}

/** The sinks and optional queue that requests use until a reload replaces them. */
interface SinkGeneration {
  readonly sinks: readonly Sink[];
  readonly queue: OptionalSinkQueue;
  inFlight: number;
  onIdle: (() => void) | null;
}

const HTTP_METHODS = new Set([
  "CONNECT",
  "DELETE",
  "GET",
  "HEAD",
  "OPTIONS",
  "PATCH",
  "POST",
  "PUT",
  "TRACE",
]);

export function createCollectorHandler(options: CollectorAppOptions): CollectorHandlerBundle {
  const maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
  const maxRequestBytes = options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
  const readinessCacheMs = options.readinessCacheMs ?? DEFAULT_READINESS_CACHE_MS;
  const now = options.now ?? (() => new Date());
  let currentRegistry = options.registry;
  let currentSources = options.sources;
  const stats: PublishStats = {
    quarantineDropped: 0,
    optionalDropped: 0,
    optionalFailed: 0,
    dedupDropped: 0,
    consentDropped: 0,
  };
  const dedupStore: DedupStore =
    options.dedupStore ??
    new MemoryDedupStore({
      ...(options.dedupTtlMs !== undefined ? { ttlMs: options.dedupTtlMs } : {}),
      now,
    });
  const logger = createCollectorLogger(options.logger);

  function requirePiiSecret(sourcesList: CollectorAppOptions["sources"]): void {
    if (!options.piiSecret && sourcesList.some((source) => source.piiAction === "hash")) {
      throw new Error("OAE_PII_SECRET is required when any source uses pii_action: hash");
    }
  }
  requirePiiSecret(options.sources);

  function privacyFor(
    cloudEvent: OaeCloudEvent,
    privacy: RegistryPrivacyPolicy,
    source: (typeof currentSources)[number],
  ) {
    return applyPrivacy(cloudEvent, privacy, source.piiAction, options.piiSecret ?? "");
  }

  function observeNormalized(
    source: (typeof currentSources)[number],
    message: { readonly context?: Record<string, unknown> },
    generatedId: boolean,
    headerTraceparent?: string,
  ): void {
    if (generatedId) increment("oae.generated_ids", { source: source.id });
    const traceparent = headerTraceparent ?? message.context?.traceparent;
    if (traceparent !== undefined && !isValidTraceparent(traceparent)) {
      increment("oae.invalid_traceparent", { source: source.id });
    }
  }

  function observeRejection(source: (typeof currentSources)[number], reason: string): void {
    increment("oae.events.rejected", { source: source.id, reason });
    setRequestAttributes({
      "oae.outcome": "rejected",
      "oae.reject_reason": reason,
    });
  }

  function observeConsentDrop(category: string): void {
    stats.consentDropped += 1;
    increment("oae.consent_dropped", { category });
    setRequestAttributes({ "oae.outcome": "consent_dropped" });
  }

  function observeAccepted(
    sourceId: string,
    event: OaeCloudEvent,
    { deprecated, unplanned }: { readonly deprecated: boolean; readonly unplanned: boolean },
  ): void {
    increment("oae.events.accepted", {
      source: sourceId,
      type: unplanned ? "unplanned" : event.type,
    });
    if (deprecated) increment("oae.deprecated_hits", { type: event.type });
  }

  function createOptionalQueue(): OptionalSinkQueue {
    return new OptionalSinkQueue({
      ...(options.optionalQueueCapacity !== undefined
        ? { capacity: options.optionalQueueCapacity }
        : {}),
      ...(options.retry !== undefined ? { retry: options.retry } : {}),
      stats,
      onError: (sinkName) => {
        logger.warn({ sink: sinkName }, "optional sink publish failed");
      },
    });
  }

  function createGeneration(sinks: readonly Sink[]): SinkGeneration {
    return { sinks, queue: createOptionalQueue(), inFlight: 0, onIdle: null };
  }

  let current = createGeneration(options.sinks ?? []);
  // Settles when every replaced generation is drained and its sinks are closed.
  let retired: Promise<void> = Promise.resolve();

  function warnQuarantineWithoutDlq(
    sourcesList: readonly (typeof currentSources)[number][],
    sinksList: readonly Sink[],
  ): void {
    for (const source of sourcesList) {
      if (source.unplannedMode === "quarantine") {
        const hasDlq = sinksForSource(source, sinksList).some((s) => s.deadLetter);
        if (!hasDlq) {
          logger.warn(
            { source: source.id },
            "source uses quarantine mode without a dead-letter sink; unplanned events will be dropped",
          );
        }
      }
    }
  }

  warnQuarantineWithoutDlq(currentSources, current.sinks);

  let cachedReady: { ok: boolean; reason?: string; expiresAt: number } | null = null;

  async function handleReadyz(): Promise<CollectorResponse> {
    const currentMs = now().getTime();
    if (cachedReady && currentMs < cachedReady.expiresAt) {
      if (cachedReady.ok) {
        return jsonResponse(200, { status: "ok" });
      }
      return jsonResponse(503, {
        status: "not_ready",
        reason: cachedReady.reason,
      });
    }

    if (!currentRegistry) {
      cachedReady = {
        ok: false,
        reason: "registry_not_loaded",
        expiresAt: currentMs + readinessCacheMs,
      };
      return jsonResponse(503, {
        status: "not_ready",
        reason: cachedReady.reason,
      });
    }

    const requiredSinks = current.sinks.filter((s) => s.required && !s.deadLetter);
    for (const sink of requiredSinks) {
      if (!sink.checkReady) continue;
      const ac = new AbortController();
      try {
        await sink.checkReady(ac.signal);
      } catch {
        cachedReady = {
          ok: false,
          reason: `sink_unreachable:${sink.name}`,
          expiresAt: currentMs + readinessCacheMs,
        };
        return jsonResponse(503, {
          status: "not_ready",
          reason: cachedReady.reason,
        });
      }
    }

    cachedReady = { ok: true, expiresAt: currentMs + readinessCacheMs };
    return jsonResponse(200, { status: "ok" });
  }

  function handlePreflight(req: CollectorRequest): CollectorResponse {
    const origin = getHeader(req.headers, "origin");
    if (!isPreflightOriginAllowed(origin, currentSources)) {
      return problemResponse({
        type: "about:blank",
        title: "Forbidden",
        status: 403,
        code: "forbidden_origin",
        detail: "Origin is not allowed",
      });
    }
    return {
      status: 204,
      headers: {
        ...corsHeaders(origin!),
        "access-control-allow-methods": "POST, OPTIONS",
        "access-control-allow-headers": "Authorization, Content-Type, traceparent, tracestate",
      },
      body: Buffer.alloc(0),
    };
  }

  async function handleIngest(
    req: CollectorRequest,
    call: CoreCallType | "batch",
    generation: SinkGeneration,
  ): Promise<CollectorResponse> {
    const isBatch = call === "batch";
    if (!isAcceptedContentType(getHeader(req.headers, "content-type"))) {
      return problemResponse({
        type: "about:blank",
        title: "Unsupported Media Type",
        status: 415,
        code: "unsupported_media_type",
        detail: "Content-Type must be application/json or text/plain",
      });
    }

    // Stage 1: size limits + JSON parse
    const parsed = parseIngestBody(req.body, {
      isBatch,
      maxMessageBytes,
      maxRequestBytes,
    });
    if (!parsed.ok) {
      return problemResponse({
        type: "about:blank",
        title: parsed.status === 413 ? "Payload Too Large" : "Bad Request",
        status: parsed.status,
        code: parsed.code,
        detail: parsed.message,
      });
    }

    // Stage 2: authenticate write key -> resolve source
    const authHeader = getHeader(req.headers, "authorization");
    const auth = authenticateSource(authHeader, parsed.body, currentSources);
    if (!auth.ok) {
      return problemResponse({
        type: "about:blank",
        title: "Unauthorized",
        status: 401,
        code: auth.code,
        detail: auth.message,
      });
    }

    setRequestAttributes({ "oae.source_id": auth.source.id, "oae.call": call });

    // Stage 3: Origin check
    const originHeader = getHeader(req.headers, "origin");
    const originCheck = checkOrigin(originHeader, auth.source);
    if (!originCheck.ok) {
      return problemResponse({
        type: "about:blank",
        title: "Forbidden",
        status: 403,
        code: originCheck.code,
        detail: originCheck.message,
      });
    }
    const extraHeaders: Record<string, string> = originCheck.allowOrigin
      ? corsHeaders(originCheck.allowOrigin)
      : {};

    const registry = currentRegistry;
    const { sinks: activeSinks, queue: activeOptionalQueue } = generation;
    if (!registry) {
      return problemResponse(
        {
          type: "about:blank",
          title: "Service Unavailable",
          status: 503,
          code: "registry_not_loaded",
          detail: "Schema registry is not loaded",
        },
        { ...extraHeaders, "retry-after": "5" },
      );
    }

    const nowDate = now();
    const receivedAt = nowDate.toISOString();

    if (!isBatch) {
      // Stage 4: single-call shape
      const shape = validateSingleCallShape(call, parsed.body);
      if (!shape.ok) {
        observeRejection(auth.source, shape.code);
        return problemResponse(
          {
            type: "about:blank",
            title: "Unprocessable Entity",
            status: 422,
            code: shape.code,
            errors: shape.errors,
          },
          extraHeaders,
        );
      }

      // Stage 5: normalize
      const normalized = normalizeMessage(shape.message, {
        receivedAt,
        keepIp: auth.source.keepIp,
        ...(options.generateId ? { generateId: options.generateId } : {}),
      });

      observeNormalized(
        auth.source,
        normalized.message,
        normalized.generatedId,
        getHeader(req.headers, "traceparent"),
      );

      // Stage 6: resolve type
      const resolution = resolveEventType(normalized.message, auth.source, registry);
      if (!resolution.ok) {
        observeRejection(auth.source, resolution.code);
        return problemResponse(
          {
            type: "about:blank",
            title: "Unprocessable Entity",
            status: 422,
            code: resolution.code,
            errors: resolution.errors,
          },
          extraHeaders,
        );
      }

      // Stage 7: event schema validation
      const headerTraceparent = getHeader(req.headers, "traceparent");
      const headerTracestate = getHeader(req.headers, "tracestate");
      const validated = validateEventSchema(normalized.message, resolution, {
        source: auth.source,
        registry,
        partitionSecret: options.partitionSecret,
        receivedAt,
        now: nowDate,
        ...(headerTraceparent !== undefined ? { headerTraceparent } : {}),
        ...(headerTracestate !== undefined ? { headerTracestate } : {}),
      });
      if (!validated.ok) {
        if (validated.rejection && auth.source.dlqOnReject) {
          const privacy = privacyFor(
            validated.rejection.cloudEvent,
            validated.rejection.privacy,
            auth.source,
          );
          if (!privacy.publish) {
            observeConsentDrop(privacy.category);
            return jsonResponse(200, { success: true }, extraHeaders);
          }
          const ac = new AbortController();
          const deadLettered = await publishEvents(
            [
              {
                cloudEvent: privacy.cloudEvent,
                quarantine: false,
                rejectionReason: validated.code,
              },
            ],
            {
              source: auth.source,
              sinks: activeSinks,
              signal: ac.signal,
              stats,
              ...(options.retry !== undefined ? { retry: options.retry } : {}),
              optionalQueue: activeOptionalQueue,
            },
          );
          if (!deadLettered.ok) {
            return problemResponse(
              {
                type: "about:blank",
                title: "Service Unavailable",
                status: 503,
                code: "sink_publish_failed",
                detail: "Dead-letter sink failed to accept event",
              },
              {
                ...extraHeaders,
                "retry-after": String(deadLettered.retryAfter),
              },
            );
          }
        }
        observeRejection(auth.source, validated.code);
        return problemResponse(
          {
            type: "about:blank",
            title: "Unprocessable Entity",
            status: 422,
            code: validated.code,
            errors: validated.errors,
          },
          extraHeaders,
        );
      }

      // Stage 8: consent gate, then PII actions.
      const privacy = privacyFor(validated.cloudEvent, validated.privacy, auth.source);
      if (!privacy.publish) {
        observeConsentDrop(privacy.category);
        return jsonResponse(200, { success: true }, extraHeaders);
      }

      // Stage 9: deduplicate on (source, id). Lookup here; record only after stage 10 succeeds.
      if (await dedupStore.has(privacy.cloudEvent.source, privacy.cloudEvent.id)) {
        stats.dedupDropped += 1;
        increment("oae.duplicates", { source: auth.source.id });
        setRequestAttributes({ "oae.outcome": "duplicate" });
        return jsonResponse(200, { success: true }, extraHeaders);
      }

      // Stage 10: publish
      const ac = new AbortController();
      const pub = await publishEvents(
        [{ cloudEvent: privacy.cloudEvent, quarantine: validated.quarantine }],
        {
          source: auth.source,
          sinks: activeSinks,
          signal: ac.signal,
          stats,
          ...(options.retry !== undefined ? { retry: options.retry } : {}),
          optionalQueue: activeOptionalQueue,
          onOptionalError: (sinkName) => {
            logger.warn({ source: auth.source.id, sink: sinkName }, "optional sink publish failed");
          },
        },
      );
      if (!pub.ok) {
        return problemResponse(
          {
            type: "about:blank",
            title: "Service Unavailable",
            status: 503,
            code: "sink_publish_failed",
            detail: "Required sink failed to accept event",
          },
          { ...extraHeaders, "retry-after": String(pub.retryAfter) },
        );
      }

      await dedupStore.record(privacy.cloudEvent.source, privacy.cloudEvent.id);
      observeAccepted(auth.source.id, privacy.cloudEvent, validated);
      setRequestAttributes({
        "oae.outcome": validated.quarantine ? "quarantined" : "accepted",
        ...(privacy.cloudEvent.sessionid !== undefined
          ? { "session.id": privacy.cloudEvent.sessionid }
          : {}),
      });

      logger.info(
        {
          source: auth.source.id,
          id: privacy.cloudEvent.id,
          type: privacy.cloudEvent.type,
        },
        "ingest accepted",
      );
      return jsonResponse(200, { success: true }, extraHeaders);
    }

    // Batch request
    const wrapper = validateBatchWrapper(parsed.body);
    if (!wrapper.ok) {
      return problemResponse(
        {
          type: "about:blank",
          title: "Bad Request",
          status: 400,
          code: wrapper.code,
          errors: wrapper.errors,
        },
        extraHeaders,
      );
    }

    const rejected: { index: number; code: string }[] = [];
    const accepted: PublishItem[] = [];
    const deadLetters: PublishItem[] = [];
    const acceptedFlags: { deprecated: boolean; unplanned: boolean }[] = [];
    const seenInBatch = new Set<string>();
    for (let i = 0; i < wrapper.items.length; i++) {
      const rawItem = wrapper.items[i];
      const itemBytes = Buffer.byteLength(stringifyJsonLossless(rawItem), "utf8");
      if (itemBytes > maxMessageBytes) {
        rejected.push({ index: i, code: "payload_too_large" });
        continue;
      }

      const shape = validateBatchItemShape(rawItem, wrapper.sentAt, wrapper.context);
      if (!shape.ok) {
        rejected.push({ index: i, code: shape.code });
        continue;
      }

      const normalized = normalizeMessage(shape.message, {
        receivedAt,
        keepIp: auth.source.keepIp,
        ...(options.generateId ? { generateId: options.generateId } : {}),
      });

      observeNormalized(auth.source, normalized.message, normalized.generatedId);
      const resolution = resolveEventType(normalized.message, auth.source, registry);
      if (!resolution.ok) {
        rejected.push({ index: i, code: resolution.code });
        continue;
      }

      const validated = validateEventSchema(normalized.message, resolution, {
        source: auth.source,
        registry,
        partitionSecret: options.partitionSecret,
        receivedAt,
        now: nowDate,
      });
      if (!validated.ok) {
        if (validated.rejection && auth.source.dlqOnReject) {
          const privacy = privacyFor(
            validated.rejection.cloudEvent,
            validated.rejection.privacy,
            auth.source,
          );
          if (!privacy.publish) {
            observeConsentDrop(privacy.category);
            continue;
          }
          deadLetters.push({
            cloudEvent: privacy.cloudEvent,
            quarantine: false,
            rejectionReason: validated.code,
          });
        }
        rejected.push({ index: i, code: validated.code });
        continue;
      }

      // Stage 8: consent gate, then PII actions.
      const privacy = privacyFor(validated.cloudEvent, validated.privacy, auth.source);
      if (!privacy.publish) {
        observeConsentDrop(privacy.category);
        continue;
      }

      // Stage 9: deduplicate on (source, id).
      const dedupKey = `${privacy.cloudEvent.source}\0${privacy.cloudEvent.id}`;
      if (
        seenInBatch.has(dedupKey) ||
        (await dedupStore.has(privacy.cloudEvent.source, privacy.cloudEvent.id))
      ) {
        stats.dedupDropped += 1;
        increment("oae.duplicates", { source: auth.source.id });
        continue;
      }
      seenInBatch.add(dedupKey);

      accepted.push({
        cloudEvent: privacy.cloudEvent,
        quarantine: validated.quarantine,
      });
      acceptedFlags.push(validated);
    }

    if (accepted.length > 0 || deadLetters.length > 0) {
      const ac = new AbortController();
      const pub = await publishEvents([...deadLetters, ...accepted], {
        source: auth.source,
        sinks: activeSinks,
        signal: ac.signal,
        stats,
        ...(options.retry !== undefined ? { retry: options.retry } : {}),
        optionalQueue: activeOptionalQueue,
        onOptionalError: (sinkName) => {
          logger.warn({ source: auth.source.id, sink: sinkName }, "optional sink publish failed");
        },
      });
      if (!pub.ok) {
        return problemResponse(
          {
            type: "about:blank",
            title: "Service Unavailable",
            status: 503,
            code: "sink_publish_failed",
            detail: "Required sink failed to accept batch",
          },
          { ...extraHeaders, "retry-after": String(pub.retryAfter) },
        );
      }

      for (const [index, item] of accepted.entries()) {
        await dedupStore.record(item.cloudEvent.source, item.cloudEvent.id);
        observeAccepted(auth.source.id, item.cloudEvent, acceptedFlags[index]!);
      }
    }

    for (const rejection of rejected) {
      increment("oae.events.rejected", {
        source: auth.source.id,
        reason: rejection.code,
      });
    }
    if (rejected.length > 0) {
      setRequestAttributes({
        "oae.outcome": "rejected",
        "oae.reject_reason": rejected[0]!.code,
      });
    } else if (accepted.length > 0) {
      setRequestAttributes({
        "oae.outcome": accepted.every((item) => item.quarantine) ? "quarantined" : "accepted",
      });
    }

    logger.info(
      {
        source: auth.source.id,
        batch: true,
        total: wrapper.items.length,
        rejected: rejected.length,
      },
      "batch processed",
    );
    if (rejected.length > 0) {
      return jsonResponse(200, { success: true, rejected }, extraHeaders);
    }
    return jsonResponse(200, { success: true }, extraHeaders);
  }

  async function route(
    req: CollectorRequest,
    generation: SinkGeneration,
  ): Promise<CollectorResponse> {
    const pathname = stripQuery(req.path);
    const method = req.method.toUpperCase();

    if (pathname === "/healthz") {
      if (method === "GET") {
        return jsonResponse(200, { status: "ok" });
      }
      if (method === "HEAD") {
        const res = jsonResponse(200, { status: "ok" });
        return {
          status: res.status,
          headers: res.headers,
          body: Buffer.alloc(0),
        };
      }
      return problemResponse(
        {
          type: "about:blank",
          title: "Method Not Allowed",
          status: 405,
          code: "method_not_allowed",
        },
        { allow: "GET, HEAD" },
      );
    }

    if (pathname === "/readyz") {
      if (method === "GET") {
        return handleReadyz();
      }
      if (method === "HEAD") {
        const res = await handleReadyz();
        return {
          status: res.status,
          headers: res.headers,
          body: Buffer.alloc(0),
        };
      }
      return problemResponse(
        {
          type: "about:blank",
          title: "Method Not Allowed",
          status: 405,
          code: "method_not_allowed",
        },
        { allow: "GET, HEAD" },
      );
    }

    const ingestCall = Object.hasOwn(INGEST_ROUTES, pathname) ? INGEST_ROUTES[pathname] : undefined;
    if (ingestCall !== undefined) {
      if (method === "OPTIONS") {
        return handlePreflight(req);
      }
      if (method === "POST") {
        return handleIngest(req, ingestCall, generation);
      }
      return problemResponse(
        {
          type: "about:blank",
          title: "Method Not Allowed",
          status: 405,
          code: "method_not_allowed",
        },
        { allow: "POST, OPTIONS" },
      );
    }

    return problemResponse({
      type: "about:blank",
      title: "Not Found",
      status: 404,
      code: "not_found",
    });
  }

  const handleRequest: CollectorHandler = async (
    req: CollectorRequest,
  ): Promise<CollectorResponse> => {
    const start = performance.now();
    const pathname = stripQuery(req.path);
    let res: CollectorResponse;
    const generation = current;
    generation.inFlight += 1;
    try {
      res = await route(req, generation);
    } catch (err) {
      const code =
        err !== null && typeof err === "object" && "code" in err && typeof err.code === "string"
          ? err.code
          : "internal_error";
      logger.error({ code }, "unhandled error");
      res = problemResponse({
        type: "about:blank",
        title: "Internal Server Error",
        status: 500,
        code: "internal_error",
      });
    } finally {
      generation.inFlight -= 1;
      if (generation.inFlight === 0) generation.onIdle?.();
    }
    const durationMs = Math.round((performance.now() - start) * 100) / 100;
    logger.info(
      {
        req: { method: req.method.toUpperCase(), url: pathname },
        res: { statusCode: res.status },
        durationMs,
      },
      "request completed",
    );
    return res;
  };

  const handle: CollectorHandler = (req) => {
    const pathname = stripQuery(req.path);
    const method = req.method.toUpperCase();
    // Method and path are the caller's text: only known values reach telemetry.
    const spanMethod = HTTP_METHODS.has(method) ? method : "_OTHER";
    const route =
      pathname === "/healthz" || pathname === "/readyz" || Object.hasOwn(INGEST_ROUTES, pathname)
        ? pathname
        : undefined;
    const spanName = spanMethod === "_OTHER" ? "HTTP" : spanMethod;
    return withRequestSpan(
      route !== undefined ? `${spanName} ${route}` : spanName,
      {
        "http.request.method": spanMethod,
        ...(route !== undefined ? { "http.route": route } : {}),
      },
      requestParentContext(getHeader(req.headers, "traceparent")),
      () => handleRequest(req),
      (res) => res.status,
    );
  };

  async function retire(generation: SinkGeneration): Promise<void> {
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
    // Checked before anything is swapped, so a refused reload changes nothing.
    if (update.sources !== undefined) requirePiiSecret(update.sources);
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

  return {
    handle,
    stats,
    logger,
    reload,
    drainAndCloseSinks,
  };
}
