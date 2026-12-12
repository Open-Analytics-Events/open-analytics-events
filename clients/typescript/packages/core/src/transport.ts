import type { Message } from "./types.ts";

/** What became of one attempt, in terms of the delivery rules and not of a protocol. */
export type SendResult =
  /** Taken by the receiver, except the items whose positions are in `rejected`. */
  | { kind: "accepted"; rejected?: number[]; detail?: string }
  /** Worth another attempt; `afterMs` or `atMs` (epoch) when the receiver said how long to wait. */
  | { kind: "retry"; afterMs?: number; atMs?: number; detail?: string }
  /** Refused: `rejected` as invalid, `failed` for a reason a retry cannot fix. */
  | { kind: "refused"; code: "rejected" | "failed"; detail?: string };

/** Owns the encoding of messages and how they travel. */
export interface Transport<Payload = unknown> {
  /** The encoded size of one message in bytes. */
  sizeOf(message: Message): number;
  /** Encodes one request; the same payload is sent again on a retry. */
  encode(messages: readonly Message[]): { payload: Payload; bytes: number };
  send(payload: Payload): Promise<SendResult>;
}
