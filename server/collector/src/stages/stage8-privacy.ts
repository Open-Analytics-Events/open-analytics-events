import { createHmac } from "node:crypto";
import { cloneLossless, type OaeCloudEvent } from "@openanalyticsevents/server-core";
import type { RegistryPrivacyPolicy } from "@openanalyticsevents/server-registry";
import type { PiiAction } from "../types.ts";

const IDENTIFIER_TRAITS = new Set([
  "address",
  "email",
  "firstName",
  "id",
  "lastName",
  "name",
  "phone",
  "username",
  "website",
]);

export const NO_SCHEMA_PRIVACY: RegistryPrivacyPolicy = {
  consentCategories: [],
  directProperties: [],
};

export type PrivacyResult =
  | { readonly publish: true; readonly cloudEvent: OaeCloudEvent }
  | { readonly publish: false; readonly category: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Applies `action` to the named keys of `container`. Returns `undefined` when `container` is not an
 * object: a rejected event may carry anything there, and it cannot be checked key by key.
 */
function protect(
  container: unknown,
  names: Iterable<string>,
  action: PiiAction,
  secret: string,
): Record<string, unknown> | undefined {
  if (!isPlainObject(container)) return undefined;
  const out = { ...container };
  for (const name of names) {
    if (!Object.hasOwn(out, name)) continue;
    const value = transformValue(out[name], action, secret);
    if (value === undefined) delete out[name];
    else out[name] = value;
  }
  return out;
}

function transformValue(value: unknown, action: PiiAction, secret: string): unknown {
  if (action === "allow") return value;
  if (action === "drop" || typeof value !== "string") return undefined;
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

export function applyPrivacy(
  event: OaeCloudEvent,
  policy: RegistryPrivacyPolicy,
  action: PiiAction,
  piiSecret: string,
): PrivacyResult {
  const consent: unknown = event.data.context?.consent;
  for (const category of policy.consentCategories) {
    if (!isPlainObject(consent) || consent[category] !== true) return { publish: false, category };
  }

  if (action === "allow") return { publish: true, cloudEvent: event };

  const cloudEvent = cloneLossless(event);
  const data: Record<string, unknown> = { ...cloudEvent.data };
  // Only a track event has `eventname`; an event may itself be named "identify".
  const isIdentify = event.eventname === undefined && event.type.split(".").at(-2) === "identify";
  const protections: [string, Iterable<string>][] = [];
  if (policy.directProperties.length > 0) {
    protections.push(["properties", policy.directProperties]);
  }
  if (isIdentify) protections.push(["traits", IDENTIFIER_TRAITS]);
  for (const [field, names] of protections) {
    if (data[field] === undefined) continue;
    const value = protect(data[field], names, action, piiSecret);
    if (value === undefined) delete data[field];
    else data[field] = value;
  }
  // Libraries repeat the user's traits here, on any call.
  const context = data.context;
  if (isPlainObject(context) && context.traits !== undefined) {
    const { traits, ...rest } = context;
    const value = protect(traits, IDENTIFIER_TRAITS, action, piiSecret);
    data.context = value === undefined ? rest : { ...rest, traits: value };
  }
  return {
    publish: true,
    cloudEvent: { ...cloudEvent, data: data as OaeCloudEvent["data"] },
  };
}
