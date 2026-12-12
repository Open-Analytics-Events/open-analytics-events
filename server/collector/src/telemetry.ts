import { AsyncLocalStorage } from "node:async_hooks";
import {
  metrics,
  SpanKind,
  SpanStatusCode,
  trace,
  TraceFlags,
  ROOT_CONTEXT,
  type Attributes,
  type Context,
  type SpanContext,
  type Span,
} from "@opentelemetry/api";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { isValidTraceparent } from "@openanalyticsevents/server-core";

const INSTRUMENTATION_NAME = "oae.collector";
interface RequestScope {
  readonly span: Span;
  /** From the request's `traceparent` header. */
  readonly caller?: SpanContext;
}

const requests = new AsyncLocalStorage<RequestScope>();

export function startCollectorTelemetry(
  env: Readonly<Record<string, string | undefined>> = process.env,
): NodeSDK {
  const sdk = new NodeSDK({
    serviceName: env.OTEL_SERVICE_NAME ?? "oae-collector",
    traceExporter: new OTLPTraceExporter(),
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter(),
      }),
    ],
  });
  sdk.start();
  return sdk;
}

export function increment(
  name:
    | "oae.events.accepted"
    | "oae.events.rejected"
    | "oae.duplicates"
    | "oae.generated_ids"
    | "oae.deprecated_hits"
    | "oae.consent_dropped"
    | "oae.invalid_traceparent",
  attributes: Attributes,
): void {
  metrics.getMeter(INSTRUMENTATION_NAME).createCounter(name).add(1, attributes);
}

export function recordSinkDuration(
  seconds: number,
  attributes: {
    readonly sink: string;
    readonly outcome: "success" | "failure";
  },
): void {
  metrics
    .getMeter(INSTRUMENTATION_NAME)
    .createHistogram("oae.sink.publish.duration", { unit: "s" })
    .record(seconds, attributes);
}

export function spanContextFromTraceparent(
  traceparent: string | undefined,
): SpanContext | undefined {
  if (!isValidTraceparent(traceparent)) return undefined;
  const parts = traceparent.split("-");
  return {
    traceId: parts[1]!,
    spanId: parts[2]!,
    traceFlags: Number.parseInt(parts[3]!, 16) & TraceFlags.SAMPLED,
    isRemote: true,
  };
}

export function requestParentContext(traceparent: string | undefined): Context {
  const spanContext = spanContextFromTraceparent(traceparent);
  return spanContext ? trace.setSpanContext(ROOT_CONTEXT, spanContext) : ROOT_CONTEXT;
}

export function setRequestAttributes(attributes: Attributes): void {
  const span = requests.getStore()?.span ?? trace.getActiveSpan();
  span?.setAttributes(attributes);
}

export async function withRequestSpan<T>(
  name: string,
  attributes: Attributes,
  parent: Context,
  run: () => Promise<T>,
  statusOf: (result: T) => number,
): Promise<T> {
  return trace
    .getTracer(INSTRUMENTATION_NAME)
    .startActiveSpan(name, { kind: SpanKind.SERVER, attributes }, parent, async (span) => {
      try {
        const caller = trace.getSpanContext(parent);
        const result = await requests.run({ span, ...(caller ? { caller } : {}) }, run);
        const status = statusOf(result);
        span.setAttribute("http.response.status_code", status);
        if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
        return result;
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    });
}

/** Links to the events whose trace context is not the one the request came with. */
function linksTo(traceparents: readonly (string | undefined)[]): { context: SpanContext }[] {
  const caller = requests.getStore()?.caller;
  return traceparents.flatMap((traceparent) => {
    const context = spanContextFromTraceparent(traceparent);
    if (!context) return [];
    const isCaller = context.traceId === caller?.traceId && context.spanId === caller.spanId;
    return isCaller ? [] : [{ context }];
  });
}

export async function withPublishSpan<T>(
  sinkName: string,
  attributes: Attributes,
  traceparents: readonly (string | undefined)[],
  run: () => Promise<T>,
): Promise<T> {
  const start = performance.now();
  const request = requests.getStore()?.span;
  return trace.getTracer(INSTRUMENTATION_NAME).startActiveSpan(
    `publish ${sinkName}`,
    {
      kind: SpanKind.PRODUCER,
      attributes: {
        "messaging.operation.name": "publish",
        "messaging.destination.name": sinkName,
        ...attributes,
      },
      links: linksTo(traceparents),
    },
    request ? trace.setSpan(ROOT_CONTEXT, request) : ROOT_CONTEXT,
    async (span) => {
      let outcome: "success" | "failure" = "success";
      try {
        return await run();
      } catch (error) {
        outcome = "failure";
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
        recordSinkDuration((performance.now() - start) / 1000, {
          sink: sinkName,
          outcome,
        });
      }
    },
  );
}
