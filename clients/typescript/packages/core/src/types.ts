// The types of a call come from the model package (ADR-007): no copy of a call's fields lives here. The
// library adds its own: the sources it reads its environment through.
export type {
  AliasFields,
  Call,
  CallType,
  EventName,
  GroupFields,
  GroupId,
  IdentifyFields,
  Message,
  MessageId,
  PageFields,
  ScreenFields,
  TrackFields,
} from "@openanalyticsevents/model";

import type { Message, MessageId } from "@openanalyticsevents/model";

/** A message the library gave its `messageId`: it always sends one (`M-message-id`). */
export type Stamped = Message & { messageId: MessageId };

/** Everything the library reads from its environment. */
export interface Sources {
  /** Milliseconds since the Unix epoch. */
  clock(): number;
  /** A new messageId. */
  ids(): string;
  /** Uniform in [0, 1), for the retry jitter. */
  random(): number;
  /** Runs `task` after `delayMs`; the returned function cancels it. */
  schedule(delayMs: number, task: () => void): () => void;
}
