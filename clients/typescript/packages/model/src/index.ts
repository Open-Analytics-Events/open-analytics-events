// The domain layer of the OAE model (spec/model.md), in TypeScript. It names no encoding and no transport:
// the libraries add delivery (messageId, timestamp, context) and send; the collector receives.
//
// The types are hand-written, after the generated protobuf types of @openanalyticsevents/proto, which are
// the model's single source (ADR-007). They do not look like protobuf: open objects are plain objects, and
// a value object is a string, so that a bad value is data a call reports `invalid`, never an exception.
// test/counterpart.test.ts fails when a field of the generated types has no counterpart here.

export { isSendable } from "./rules.ts";
export { type Address, type GroupTraits, type Organization, type UserTraits } from "./traits.ts";
export {
  type Alias,
  type AliasFields,
  type ApplicationFields,
  type Call,
  CALL_TYPES,
  type CallType,
  type CommonFields,
  type Group,
  type GroupFields,
  type Identify,
  type IdentifyFields,
  type Message,
  type Page,
  type PageFields,
  type Screen,
  type ScreenFields,
  type SharedFields,
  type Track,
  type TrackFields,
} from "./calls.ts";
export {
  type Consent,
  type Context,
  type FormatVersion,
  type OaeContext,
  SPEC_VERSION,
  type SessionId,
  type TraceContext,
} from "./context.ts";
export { type Identity, hasIdentity } from "./identity.ts";
export { type Integrations, type Properties } from "./open.ts";
export type { AnonymousId, EventName, GroupId, MessageId, PreviousId, UserId } from "./value.ts";
