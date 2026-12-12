import type { AnonymousId, UserId } from "./value.ts";

/** Who made the call: at least one of the two (`M-identity-least-one`). */
export interface Identity {
  userId?: UserId | undefined;
  anonymousId?: AnonymousId | undefined;
}

/** Whether the message carries an identity that is present and non-empty (`M-identity-least-one`, `M-identity-ids`). */
export function hasIdentity(message: Identity): boolean {
  const given = [message.userId, message.anonymousId].filter((id) => id !== undefined);
  return given.length > 0 && given.every((id) => typeof id === "string" && id !== "");
}
