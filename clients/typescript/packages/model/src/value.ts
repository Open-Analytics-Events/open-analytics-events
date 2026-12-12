// Value objects with a rule of the model. Each is a string: the rule is checked by `isSendable` and by
// the receiver, never by a constructor, because a typed call does not throw for a bad value (B-invalid-call).

/** The user's id in the application: non-empty when present (`M-identity-ids`). */
export type UserId = string;
/** An id for a visitor who is not known yet: non-empty when present (`M-identity-ids`). */
export type AnonymousId = string;
/** Identifies a message so a receiver can drop duplicates: non-empty (`M-message-id`). */
export type MessageId = string;
/** What the user did: 1 to 200 characters, counted as code points (`M-track-event`). */
export type EventName = string;
/** The group of a `group` call: non-empty (`M-group-id`). */
export type GroupId = string;
/** The earlier identity of an `alias` call: non-empty (`M-alias-previous-id`). */
export type PreviousId = string;
