import { slug, type CoreCallType, type IngestMessage } from "@openanalyticsevents/server-core";
import type { CompiledRegistry } from "@openanalyticsevents/server-registry";
import type { ProblemError, SourceConfig } from "../types.ts";

export type TypeResolutionResult =
  | { readonly ok: true; readonly kind: "core"; readonly call: CoreCallType }
  | { readonly ok: true; readonly kind: "planned"; readonly eventSlug: string }
  | { readonly ok: true; readonly kind: "unplanned"; readonly eventSlug: string }
  | { readonly ok: true; readonly kind: "quarantine"; readonly eventSlug: string }
  | {
      readonly ok: false;
      readonly code: "invalid_event_name" | "unplanned_event";
      readonly errors: readonly ProblemError[];
    };

/**
 * Stage 6: resolve the event type — slug, plan lookup, and `unplanned_mode`.
 */
export function resolveEventType(
  message: IngestMessage,
  source: SourceConfig,
  registry: CompiledRegistry,
): TypeResolutionResult {
  if (message.type !== "track") {
    return { ok: true, kind: "core", call: message.type };
  }

  const eventName = message.event ?? "";
  const slugRes = slug(eventName);
  if (!slugRes.ok) {
    return {
      ok: false,
      code: "invalid_event_name",
      errors: [{ pointer: "/event", message: `Invalid event name: ${slugRes.code}` }],
    };
  }

  const eventSlug = slugRes.value;
  const isPlanned = registry.plan.events.some((ev) => {
    if (ev.call !== "track") return false;
    const evSlug = slug(ev.name);
    return evSlug.ok && evSlug.value === eventSlug;
  });

  if (isPlanned) {
    return { ok: true, kind: "planned", eventSlug };
  }

  if (source.unplannedMode === "reject") {
    return {
      ok: false,
      code: "unplanned_event",
      errors: [{ pointer: "/event", message: `Unplanned event "${eventName}"` }],
    };
  }

  if (source.unplannedMode === "quarantine") {
    return { ok: true, kind: "quarantine", eventSlug };
  }

  return { ok: true, kind: "unplanned", eventSlug };
}
