import {
  isSendable,
  SPEC_VERSION,
  type AnonymousId,
  type CallType,
  type Context,
  type Message,
  type MessageId,
  type SessionId,
  type UserId,
} from "@openanalyticsevents/model";

/** What the library adds to a call; every value is optional except the id and the time. */
export interface Stamp {
  messageId: MessageId;
  now: number;
  anonymousId?: AnonymousId | undefined;
  userId?: UserId | undefined;
  sessionId?: SessionId | undefined;
  traceparent?: string | undefined;
  context?: Context | undefined;
}

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A JSON copy, so that later changes by the application do not reach the queue. */
const snapshot = (value: unknown): Fields => JSON.parse(JSON.stringify(value ?? {})) as Fields;

/**
 * Builds the message of one call, or `undefined` when it cannot be sent (B-invalid-call).
 * Never throws.
 */
export function buildMessage<C extends CallType>(
  type: C,
  fields: object,
  stamp: Stamp,
): Extract<Message, { type: C }> | undefined {
  try {
    const given = snapshot(fields);
    // A context that is not an object is left as it is: `isSendable` then reports the call invalid.
    const context = (
      given.context === undefined || isObject(given.context)
        ? {
            ...snapshot(stamp.context),
            ...(stamp.sessionId ? { sessionId: stamp.sessionId } : {}),
            ...(stamp.traceparent ? { traceparent: stamp.traceparent } : {}),
            ...(isObject(given.context) ? given.context : {}),
            oae: { specVersion: SPEC_VERSION },
          }
        : given.context
    ) as Context;
    const message = {
      ...(stamp.anonymousId ? { anonymousId: stamp.anonymousId } : {}),
      ...(stamp.userId ? { userId: stamp.userId } : {}),
      timestamp: new Date(stamp.now).toISOString(),
      ...given,
      type,
      messageId: stamp.messageId,
      context,
    } as Extract<Message, { type: C }>;
    // Whatever the application gave, only a message that passes the model's checks is queued.
    return isSendable(message) ? message : undefined;
  } catch {
    return undefined; // not representable as JSON, for example a cycle or a BigInt
  }
}
