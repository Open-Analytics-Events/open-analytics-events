/**
 * Normative time correction (`CE-time`):
 * `receivedAt - (sentAt - originalTimestamp)` when both `sentAt` and
 * `originalTimestamp` are present and valid, else `receivedAt`.
 * The result is never later than `receivedAt` (capped at `receivedAt`),
 * formatted as RFC 3339, UTC, millisecond precision.
 */
export function correctTime(
  receivedAt: string,
  sentAt?: string,
  originalTimestamp?: string,
): string {
  const receivedMs = Date.parse(receivedAt);
  if (Number.isNaN(receivedMs)) {
    throw new RangeError(`Invalid receivedAt timestamp: ${receivedAt}`);
  }

  if (sentAt === undefined || originalTimestamp === undefined) {
    return new Date(receivedMs).toISOString();
  }

  const sentMs = Date.parse(sentAt);
  const originalMs = Date.parse(originalTimestamp);
  if (Number.isNaN(sentMs) || Number.isNaN(originalMs)) {
    return new Date(receivedMs).toISOString();
  }

  const delta = sentMs - originalMs;
  const corrected = new Date(Math.min(receivedMs, receivedMs - delta));
  // A client clock centuries off can lead outside the four-digit years that RFC 3339 can write.
  const year = corrected.getUTCFullYear();
  return new Date(year >= 0 && year <= 9999 ? corrected : receivedMs).toISOString();
}
