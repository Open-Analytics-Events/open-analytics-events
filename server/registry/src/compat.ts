import { parseSemver } from "./plan.ts";

export type BumpLevel = "patch" | "minor" | "major";
export type DiffResult = BumpLevel | "none";

const BUMP_RANK: Record<BumpLevel, number> = {
  patch: 0,
  minor: 1,
  major: 2,
};

export function maxBump(a: BumpLevel, b: BumpLevel): BumpLevel {
  return BUMP_RANK[a] >= BUMP_RANK[b] ? a : b;
}

export function bumpSatisfies(actual: BumpLevel, required: BumpLevel): boolean {
  return BUMP_RANK[actual] >= BUMP_RANK[required];
}

export function actualBump(prevVersion: string, nextVersion: string): BumpLevel {
  const prev = parseSemver(prevVersion);
  const next = parseSemver(nextVersion);
  if (next.major > prev.major) return "major";
  if (next.minor > prev.minor) return "minor";
  return "patch";
}

/** Annotations that do not affect validation (PATCH). */
const ANNOTATION_KEYS = new Set([
  "$schema",
  "$id",
  "$comment",
  "title",
  "description",
  "default",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
]);

/** Validation keywords understood by the compatibility checker (Rule 5). */
const KNOWN_KEYWORDS = new Set([
  "type",
  "properties",
  "required",
  "enum",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "pattern",
  "additionalProperties",
  "items",
  "$ref",
  "allOf",
]);

function isAnnotation(key: string): boolean {
  return ANNOTATION_KEYS.has(key) || key.startsWith("x-oae-");
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  const ka = Object.keys(a as Record<string, unknown>);
  const kb = Object.keys(b as Record<string, unknown>);
  if (ka.length !== kb.length) return false;
  return ka.every(
    (k) =>
      Object.prototype.hasOwnProperty.call(b, k) &&
      deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Computes the minimum semver bump required between two JSON Schemas (Rule 5):
 * - PATCH: no change to what validates (annotations only, except `x-oae-pii`, whose change is MAJOR).
 * - MINOR: adds optional properties, widens numeric bounds (`minimum` lowered / `maximum` raised),
 *          or adds enum values.
 * - MAJOR: anything else, including any change involving an unknown keyword.
 */
export function requiredBump(prev: unknown, next: unknown): BumpLevel {
  if (deepEqual(prev, next)) return "patch";
  if (!isObject(prev) || !isObject(next)) return "major";

  let bump: BumpLevel = "patch";

  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const key of keys) {
    const hasPrev = Object.prototype.hasOwnProperty.call(prev, key);
    const hasNext = Object.prototype.hasOwnProperty.call(next, key);
    const pv = prev[key];
    const nv = next[key];

    // A privacy classification is an annotation, but changing it changes what the data is.
    if (key === "x-oae-pii") {
      if (hasPrev !== hasNext || !deepEqual(pv, nv)) return "major";
      continue;
    }
    if (isAnnotation(key)) continue;

    if (hasPrev && hasNext && deepEqual(pv, nv)) continue;

    if (!KNOWN_KEYWORDS.has(key)) {
      return "major";
    }

    switch (key) {
      case "type":
      case "minLength":
      case "maxLength":
      case "pattern":
      case "$ref":
        return "major";

      case "minimum": {
        if (typeof pv === "number" && typeof nv === "number" && nv < pv) {
          bump = maxBump(bump, "minor");
        } else if (hasPrev && !hasNext) {
          // Removing minimum widens the lower bound.
          bump = maxBump(bump, "minor");
        } else {
          return "major";
        }
        break;
      }

      case "maximum": {
        if (typeof pv === "number" && typeof nv === "number" && nv > pv) {
          bump = maxBump(bump, "minor");
        } else if (hasPrev && !hasNext) {
          // Removing maximum widens the upper bound.
          bump = maxBump(bump, "minor");
        } else {
          return "major";
        }
        break;
      }

      case "enum": {
        if (!Array.isArray(pv) || !Array.isArray(nv)) return "major";
        const allPrevKept = pv.every((item) => nv.some((n) => deepEqual(item, n)));
        if (!allPrevKept) return "major";
        if (nv.length > pv.length) bump = maxBump(bump, "minor");
        break;
      }

      case "required": {
        const pReq = Array.isArray(pv) ? (pv as string[]) : [];
        const nReq = Array.isArray(nv) ? (nv as string[]) : [];
        const pSet = new Set(pReq);
        const nSet = new Set(nReq);
        // Any newly required field is MAJOR; removing a required field is also MAJOR per Rule 5
        // ("MINOR: adds optional properties, widens numeric bounds, or adds enum values. MAJOR: anything else").
        if (pSet.size !== nSet.size || [...pSet].some((r) => !nSet.has(r))) {
          return "major";
        }
        break;
      }

      case "properties": {
        if (!isObject(pv) || !isObject(nv)) return "major";
        const nextRequired = new Set(
          Array.isArray(next.required) ? (next.required as string[]) : [],
        );
        // Removing a property is MAJOR.
        for (const propName of Object.keys(pv)) {
          if (!Object.prototype.hasOwnProperty.call(nv, propName)) return "major";
          bump = maxBump(bump, requiredBump(pv[propName], nv[propName]));
          if (bump === "major") return "major";
        }
        // Adding a property is MINOR if optional, MAJOR if required.
        for (const propName of Object.keys(nv)) {
          if (!Object.prototype.hasOwnProperty.call(pv, propName)) {
            if (nextRequired.has(propName)) return "major";
            bump = maxBump(bump, "minor");
          }
        }
        break;
      }

      case "additionalProperties": {
        if (typeof pv === "boolean" || typeof nv === "boolean") return "major";
        bump = maxBump(bump, requiredBump(pv, nv));
        if (bump === "major") return "major";
        break;
      }

      case "items": {
        bump = maxBump(bump, requiredBump(pv, nv));
        if (bump === "major") return "major";
        break;
      }

      case "allOf": {
        if (!Array.isArray(pv) || !Array.isArray(nv) || pv.length !== nv.length) return "major";
        for (let i = 0; i < pv.length; i++) {
          bump = maxBump(bump, requiredBump(pv[i], nv[i]));
          if (bump === "major") return "major";
        }
        break;
      }
    }
  }

  return bump;
}

/**
 * Computes the semver bump required between two schemas, or `"none"` when they are identical.
 */
export function diffSchemas(prev: unknown, next: unknown): DiffResult {
  if (deepEqual(prev, next)) return "none";
  return requiredBump(prev, next);
}
