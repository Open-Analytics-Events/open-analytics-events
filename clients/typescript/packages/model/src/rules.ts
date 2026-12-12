// The checks a library makes itself before queueing a call (B-invalid-call): the rules of the model that
// need no receiver. Everything else is the receiver's to judge. Nothing here throws.
import type { Message } from "./calls.ts";
import { hasIdentity } from "./identity.ts";

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const filled = (value: unknown): boolean => typeof value === "string" && value !== "";
/** The length in Unicode code points, as `M-track-event` counts. */
export const EVENT_NAME_MAX = 200;
const lengthInCodePoints = (text: string): number => [...text].length;

/**
 * Whether a message can be sent (`B-invalid-call`): it has an identity, its open objects are objects, and
 * the fields its call requires are there and filled. A message that cannot be sent is reported `invalid`.
 */
export function isSendable(message: Message): boolean {
  if (!hasIdentity(message)) return false;
  // The four open objects are checked on every message, whatever its call: untyped code can give any of them.
  const { context, traits, properties, integrations } = message as unknown as Record<
    string,
    unknown
  >;
  const objects = [context, traits, properties, integrations];
  if (!objects.every((value) => value === undefined || isObject(value))) return false;
  switch (message.type) {
    case "track":
      return filled(message.event) && lengthInCodePoints(message.event) <= EVENT_NAME_MAX;
    case "group":
      return filled(message.groupId);
    case "alias":
      return filled(message.userId) && filled(message.previousId);
    default:
      return true;
  }
}
