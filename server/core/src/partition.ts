import { createHmac } from "node:crypto";

/**
 * Normative `CE-partitionkey`:
 * First 32 lowercase hex characters of
 * `HMAC-SHA256(secret, userId if present, else anonymousId)`.
 */
export function partitionKey(
  secret: string,
  identity: { readonly userId?: string; readonly anonymousId?: string },
): string {
  const subject =
    identity.userId !== undefined && identity.userId.length > 0
      ? identity.userId
      : identity.anonymousId;
  if (subject === undefined || subject.length === 0) {
    throw new RangeError("partitionKey requires userId or anonymousId");
  }
  return createHmac("sha256", secret).update(subject, "utf8").digest("hex").slice(0, 32);
}
