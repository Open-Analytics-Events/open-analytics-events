import {
  fromIngest,
  toValidationView,
  type IngestMessage,
  type OaeCloudEvent,
} from "@openanalyticsevents/server-core";
import type { CompiledRegistry, RegistryPrivacyPolicy } from "@openanalyticsevents/server-registry";
import type { ProblemError, SourceConfig } from "../types.ts";
import { NO_SCHEMA_PRIVACY } from "./stage8-privacy.ts";
import { ajvErrorsToProblemErrors } from "./stage4-shape.ts";
import type { TypeResolutionResult } from "./stage6-resolve.ts";

export type SchemaValidationResult =
  | {
      readonly ok: true;
      readonly cloudEvent: OaeCloudEvent;
      readonly quarantine: boolean;
      readonly deprecated: boolean;
      /** A track event that no planned schema applies to. */
      readonly unplanned: boolean;
      readonly privacy: RegistryPrivacyPolicy;
    }
  | {
      readonly ok: false;
      readonly code: "schema_violation" | "unplanned_event";
      readonly errors: readonly ProblemError[];
      readonly rejection?: {
        readonly cloudEvent: OaeCloudEvent;
        readonly privacy: RegistryPrivacyPolicy;
      };
    };

/**
 * Stage 7: validate against the event schema (newest active major first for planned track events)
 * and build the CloudEvent envelope using `fromIngest`.
 */
export function validateEventSchema(
  message: IngestMessage,
  resolution: Extract<TypeResolutionResult, { ok: true }>,
  options: {
    readonly source: SourceConfig;
    readonly registry: CompiledRegistry;
    readonly partitionSecret: string;
    readonly receivedAt: string;
    readonly now: Date;
    readonly headerTraceparent?: string;
    readonly headerTracestate?: string;
  },
): SchemaValidationResult {
  const {
    source,
    registry,
    partitionSecret,
    receivedAt,
    now,
    headerTraceparent,
    headerTracestate,
  } = options;

  const baseFromIngest = {
    sourceId: source.id,
    typePrefix: registry.plan.type_prefix,
    partitionSecret,
    receivedAt,
    keepIp: source.keepIp,
    ...(headerTraceparent !== undefined ? { headerTraceparent } : {}),
    ...(headerTracestate !== undefined ? { headerTracestate } : {}),
  };

  if (resolution.kind === "planned") {
    // Build the data object to validate against the planned schema.
    const draftEvent = fromIngest(message, baseFromIngest);
    const dataView = toValidationView(draftEvent.data);
    const trackResult = registry.validateTrack(resolution.eventSlug, dataView, now);

    if (!trackResult.matched) {
      // All versions retired / past sunset -> treat as unplanned.
      if (source.unplannedMode === "reject") {
        return {
          ok: false,
          code: "unplanned_event",
          errors: [
            {
              pointer: "/event",
              message: `No active schema for "${message.event ?? ""}"`,
            },
          ],
        };
      }
      const coreResult = registry.validateCore("track", dataView);
      const cloudEvent = fromIngest(message, {
        ...baseFromIngest,
        dataschema: coreResult.dataschema,
      });
      return {
        ok: true,
        cloudEvent,
        quarantine: source.unplannedMode === "quarantine",
        deprecated: false,
        unplanned: true,
        privacy: NO_SCHEMA_PRIVACY,
      };
    }

    if (!trackResult.valid) {
      const cloudEvent = fromIngest(message, {
        ...baseFromIngest,
        planned: { slug: resolution.eventSlug, major: trackResult.major },
        dataschema: trackResult.dataschema,
      });
      return {
        ok: false,
        code: "schema_violation",
        errors: ajvErrorsToProblemErrors(trackResult.errors),
        rejection: { cloudEvent, privacy: trackResult.privacy },
      };
    }

    const cloudEvent = fromIngest(message, {
      ...baseFromIngest,
      planned: { slug: resolution.eventSlug, major: trackResult.major },
      dataschema: trackResult.dataschema,
    });
    return {
      ok: true,
      cloudEvent,
      quarantine: false,
      deprecated: trackResult.deprecated,
      unplanned: false,
      privacy: trackResult.privacy,
    };
  }

  // Core call, unplanned (allow), or quarantine: validate against core schema.
  const draftEvent = fromIngest(message, baseFromIngest);
  const dataView = toValidationView(draftEvent.data);
  const coreResult = registry.validateCore(message.type, dataView);
  if (!coreResult.valid) {
    return {
      ok: false,
      code: "schema_violation",
      errors: ajvErrorsToProblemErrors(coreResult.errors),
    };
  }

  const cloudEvent = fromIngest(message, {
    ...baseFromIngest,
    dataschema: coreResult.dataschema,
  });

  return {
    ok: true,
    cloudEvent,
    quarantine: resolution.kind === "quarantine",
    deprecated: false,
    unplanned: message.type === "track",
    privacy: NO_SCHEMA_PRIVACY,
  };
}
