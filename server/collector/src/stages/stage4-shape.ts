import {
  cloneLossless,
  toValidationView,
  type CoreCallType,
  type IngestMessage,
} from "@openanalyticsevents/server-core";
import { ingestSchemas, Validator, type Json } from "@openanalyticsevents/spec";
import type { ProblemError } from "../types.ts";

export interface ValidationErrorLike {
  readonly instancePath?: string;
  readonly keyword?: string;
  readonly message?: string;
  readonly params?: Record<string, unknown>;
}

const CORE_CALLS = new Set<string>(["identify", "track", "page", "screen", "group", "alias"]);
const ingestValidator = new Validator(ingestSchemas());

export function ajvErrorsToProblemErrors(
  errors: readonly ValidationErrorLike[] | null | undefined,
): ProblemError[] {
  if (!errors || errors.length === 0) return [];
  const result: ProblemError[] = [];
  for (const err of errors) {
    let pointer = err.instancePath || "";
    if (err.keyword === "required" && typeof err.params?.missingProperty === "string") {
      pointer = `${pointer}/${err.params.missingProperty}`;
    } else if (pointer === "") {
      pointer = "/";
    }
    result.push({
      pointer,
      message: err.message ?? "validation failed",
    });
  }
  return result;
}

export type ShapeValidationResult =
  | { readonly ok: true; readonly message: IngestMessage }
  | {
      readonly ok: false;
      readonly code: "invalid_shape" | "type_mismatch";
      readonly errors: readonly ProblemError[];
    };

/**
 * Stage 4 (single call): validate call shape against the ingest schema.
 * `type` is implied by the path; if present in the body it must match `call`.
 */
export function validateSingleCallShape(
  call: CoreCallType,
  body: Record<string, unknown>,
): ShapeValidationResult {
  if (body.type !== undefined && body.type !== call) {
    return {
      ok: false,
      code: "type_mismatch",
      errors: [
        {
          pointer: "/type",
          message: `Body type "${String(body.type)}" does not match endpoint "/v1/${call}"`,
        },
      ],
    };
  }

  const candidate: Record<string, unknown> = { ...body, type: call };
  const validate = ingestValidator.validator(`${call}.schema.json`);
  const view = toValidationView(candidate) as Json;
  if (!validate(view)) {
    return {
      ok: false,
      code: "invalid_shape",
      errors: ajvErrorsToProblemErrors(validate.errors),
    };
  }

  return { ok: true, message: candidate as unknown as IngestMessage };
}

export type BatchWrapperResult =
  | {
      readonly ok: true;
      readonly items: readonly unknown[];
      readonly sentAt?: string;
      readonly context?: Record<string, unknown>;
    }
  | {
      readonly ok: false;
      readonly code: "invalid_shape";
      readonly errors: readonly ProblemError[];
    };

/**
 * Stage 4 (batch wrapper): verify `batch` is an array and optional top-level `sentAt`/`context` are valid.
 */
export function validateBatchWrapper(body: Record<string, unknown>): BatchWrapperResult {
  if (!Array.isArray(body.batch)) {
    return {
      ok: false,
      code: "invalid_shape",
      errors: [{ pointer: "/batch", message: "batch must be an array" }],
    };
  }
  if (body.batch.length === 0) {
    return {
      ok: false,
      code: "invalid_shape",
      errors: [{ pointer: "/batch", message: "batch must not be empty" }],
    };
  }
  if (body.sentAt !== undefined || body.context !== undefined) {
    const wrapperCheck = ingestValidator.validator("batch.schema.json");
    const wrapperView = toValidationView({
      batch: [{ type: "identify", userId: "__wrapper_check__" }],
      ...(body.sentAt !== undefined ? { sentAt: body.sentAt } : {}),
      ...(body.context !== undefined ? { context: body.context } : {}),
    }) as Json;
    if (!wrapperCheck(wrapperView)) {
      return {
        ok: false,
        code: "invalid_shape",
        errors: ajvErrorsToProblemErrors(wrapperCheck.errors),
      };
    }
  }

  return {
    ok: true,
    items: body.batch,
    ...(typeof body.sentAt === "string" ? { sentAt: body.sentAt } : {}),
    ...(body.context !== null && typeof body.context === "object" && !Array.isArray(body.context)
      ? { context: body.context as Record<string, unknown> }
      : {}),
  };
}

/**
 * Merges top-level batch `sentAt` and `context` into a batch item (item fields win),
 * then validates the item against its own `type`'s ingest schema.
 */
export function validateBatchItemShape(
  rawItem: unknown,
  topSentAt: string | undefined,
  topContext: Record<string, unknown> | undefined,
): ShapeValidationResult {
  if (rawItem === null || typeof rawItem !== "object" || Array.isArray(rawItem)) {
    return {
      ok: false,
      code: "invalid_shape",
      errors: [{ pointer: "/", message: "batch item must be an object" }],
    };
  }

  const item = rawItem as Record<string, unknown>;
  const itemType = item.type;
  if (typeof itemType !== "string" || !CORE_CALLS.has(itemType)) {
    return {
      ok: false,
      code: "invalid_shape",
      errors: [
        {
          pointer: "/type",
          message: "batch item must have a valid type",
        },
      ],
    };
  }

  const merged: Record<string, unknown> = { ...item };
  if (merged.sentAt === undefined && topSentAt !== undefined) {
    merged.sentAt = topSentAt;
  }
  if (topContext !== undefined) {
    if (merged.context === undefined) {
      merged.context = cloneLossless(topContext);
    } else if (
      merged.context !== null &&
      typeof merged.context === "object" &&
      !Array.isArray(merged.context)
    ) {
      merged.context = {
        ...cloneLossless(topContext),
        ...(merged.context as Record<string, unknown>),
      };
    }
  }

  const validate = ingestValidator.validator(`${itemType}.schema.json`);
  const view = toValidationView(merged) as Json;
  if (!validate(view)) {
    return {
      ok: false,
      code: "invalid_shape",
      errors: ajvErrorsToProblemErrors(validate.errors),
    };
  }

  return { ok: true, message: merged as unknown as IngestMessage };
}
