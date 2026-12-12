// The six calls (spec/model.md, "The calls") as a message carries them (`type` and `messageId` included),
// and what the application gives for each (the `…Fields` types).
import type { Context } from "./context.ts";
import type { AnonymousId, EventName, GroupId, MessageId, PreviousId, UserId } from "./value.ts";
import type { GroupTraits, UserTraits } from "./traits.ts";
import type { Integrations, Properties } from "./open.ts";

/** The calls: a closed set (`M-call-type`). */
export const CALL_TYPES = ["identify", "track", "page", "screen", "group", "alias"] as const;
export type CallType = (typeof CALL_TYPES)[number];

/** The fields every message may carry (spec/model.md), as it travels. */
export interface CommonFields {
  type: CallType;
  messageId?: MessageId | undefined;
  /** When the application made the call, as an RFC 3339 instant. */
  timestamp?: string | undefined;
  /** When the library sent the request that carries the message. */
  sentAt?: string | undefined;
  userId?: UserId | undefined;
  anonymousId?: AnonymousId | undefined;
  context?: Context | undefined;
  integrations?: Integrations | undefined;
  /** The credential, when the binding carries it in the message: never stored (`M-write-key`). */
  writeKey?: string | undefined;
}

/**
 * The fields that several calls share. The generated definitions of `common.schema.json` are these and
 * `CommonFields`; each call allows the ones that are its own.
 */
export interface SharedFields {
  properties?: Properties | undefined;
  traits?: UserTraits | GroupTraits | undefined;
  name?: string | undefined;
  category?: string | undefined;
}

export interface Identify extends CommonFields {
  type: "identify";
  traits?: UserTraits | undefined;
}
export interface Track extends CommonFields {
  type: "track";
  event: EventName;
  properties?: Properties | undefined;
}
export interface Page extends CommonFields {
  type: "page";
  name?: string | undefined;
  category?: string | undefined;
  properties?: Properties | undefined;
}
export interface Screen extends CommonFields {
  type: "screen";
  name?: string | undefined;
  category?: string | undefined;
  properties?: Properties | undefined;
}
export interface Group extends CommonFields {
  type: "group";
  groupId: GroupId;
  traits?: GroupTraits | undefined;
}
export interface Alias extends CommonFields {
  type: "alias";
  userId: UserId;
  previousId: PreviousId;
}

/** Any call as it travels: the message. */
export type Message = Identify | Track | Page | Screen | Group | Alias;
/** A call, before or while it travels: the same union, named after the concept. */
export type Call = Message;

/**
 * What the application gives for a call: the fields without `type` (the call says it) and `messageId`
 * `sentAt`, `writeKey` (the library's), and `timestamp` as an instant or a Date.
 */
export type ApplicationFields<C extends Message> = Omit<
  C,
  "type" | "messageId" | "timestamp" | "sentAt" | "writeKey"
> & {
  timestamp?: string | Date | undefined;
};
export type IdentifyFields = ApplicationFields<Identify>;
export type TrackFields = ApplicationFields<Track>;
export type PageFields = ApplicationFields<Page>;
export type ScreenFields = ApplicationFields<Screen>;
export type GroupFields = ApplicationFields<Group>;
/** `userId` may be left to a library that knows it, as the browser's does after `identify`. */
export type AliasFields = Omit<ApplicationFields<Alias>, "userId"> & {
  userId?: UserId | undefined;
};
