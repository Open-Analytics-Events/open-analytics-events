# OAE model

The model says what a client sends and what it means. It names no encoding and no transport: those are in the [bindings](bindings/http-json.md), and the machine-checkable shape is in the [schemas](schemas/ingest/).

## Terms

- A **call** is one of `identify`, `track`, `page`, `screen`, `group` or `alias`, made by an application through a library.
- A **message** is one call as it travels: the call's fields plus the delivery fields below.
- A **library** is an implementation of this model for application developers. An OAE library is one we ship; other senders are **foreign senders**.
- A **receiver** accepts messages; in OAE that is the collector.
- An **instant** is a point in time on the client's clock. The binding says how it is written.

## Rule ids

Model rules have ids that start with `M-`, and every requirement carries its id.

## Concepts

The format is written down once as protobuf definitions, and the schemas and the types of every language are generated from them (ADR-007). Each definition implements one concept of this document. The table maps every field to its concept; a test fails when a schema field has no concept or a concept names no field.

| Field | Concept | Kind | Rules |
|---|---|---|---|
| `type` | Call | one of the six call names, a closed set | `M-call-type` `M-call-required` |
| `event` | EventName | 1 to 200 characters, counted as code points | `M-track-event` |
| `properties` | Properties | open object, the application's | `M-object-fields` |
| `name`, `category` | View name and view category of `page` and `screen` | plain strings, no rule of their own | none |
| `traits` | UserTraits (`identify`) and GroupTraits (`group`) | open object; the standard traits are typed in code only ([traits.md](traits.md)) | `M-object-fields` |
| `groupId` | GroupId | non-empty string | `M-group-id` |
| `previousId` | PreviousId | non-empty string | `M-alias-previous-id` |
| `messageId` | MessageId | non-empty, kept across retries | `M-message-id` `M-message-id-stable` |
| `timestamp`, `sentAt` | Message: when the call was made, and when it was sent | instant | `B-instants` |
| `userId`, `anonymousId` | Identity (UserId, AnonymousId) | non-empty strings; a message has at least one | `M-identity-ids` `M-identity-least-one` `M-alias-user-id` |
| `context` | Context | open object | `M-object-fields` `M-context-open` |
| `context.sessionId` | Context: SessionId | opaque non-empty string | `M-session-id` |
| `context.traceparent`, `context.tracestate` | Context: TraceContext | strings; a library sends valid Trace Context values | `M-trace-context` |
| `context.consent` | Context: Consent | category name to `true` or `false` | `M-consent` |
| `context.ip` | Context: Ip | string; personal data | `M-context-ip` |
| `context.oae`, `context.oae.specVersion` | Context: OaeContext and SpecVersion | `specVersion` is `"1.0"` when present | `M-oae-context` `M-spec-version` |
| other `context` keys | Context: free circumstances | any | `M-context-open` |
| `integrations` | Integrations | open object, never interpreted | `M-integrations` |
| `writeKey` | WriteKey | credential string | `M-write-key` |

The calls themselves are the concepts `Identify`, `Track`, `Page`, `Screen`, `Group` and `Alias`; a `Message` is any of them as it travels, with its delivery fields (`type`, `messageId`, `timestamp`, `sentAt`, `context`, `integrations`, `writeKey`). The batch of the [binding](bindings/http-json.md) is not a model concept: it only holds messages.

## The calls

| Call | Says | Required | Optional |
|---|---|---|---|
| `identify` | who the user is | identity (below) | `traits` |
| `track` | that the user did something named | identity; `event` | `properties` |
| `page` | that the user saw a page | identity | `name`, `category`, `properties` |
| `screen` | that the user saw a screen | identity | `name`, `category`, `properties` |
| `group` | that the user belongs to a group | identity; `groupId` | `traits` |
| `alias` | that an earlier identity is the same user | `userId`; `previousId` | none |

A message MUST carry `type`, and its value MUST be one of the six call names (`M-call-type`). A message MUST have the fields its call requires (`M-call-required`): a `track` message has `event`, a `group` message `groupId`, an `alias` message `userId` and `previousId`. The optional fields are those of its own call; a field of another call has no defined meaning.

## Fields every message may carry

| Field | Kind | Meaning | Rule |
|---|---|---|---|
| `messageId` | string | Identifies the message, so a receiver can drop duplicates | OAE libraries MUST send one (`M-message-id`) |
| `timestamp` | instant | When the application made the call | optional |
| `sentAt` | instant | When the library sent the request that carries the message | optional |
| `userId` | string | The user's id in the application | see Identity |
| `anonymousId` | string | An id for a visitor who is not known yet | see Identity |
| `context` | object | Circumstances of the call: see [Context](#context) | optional |
| `integrations` | object | The application's routing hints, of no meaning to OAE | MUST be passed through unchanged (`M-integrations`) |
| `writeKey` | string | Credential, when the binding carries it in the message | never stored (`M-write-key`) |

`messageId` MUST NOT be empty and SHOULD be unique per message (`M-message-id`). When a call is retried, the message MUST keep the `messageId` of its first attempt (`M-message-id-stable`). A foreign sender may omit it; the receiver then supplies one.

`userId` and `anonymousId`, when present, MUST be non-empty strings (`M-identity-ids`). `context`, `traits`, `properties` and `integrations`, when present, MUST be objects (`M-object-fields`). `integrations` MUST NOT be interpreted by a library or a receiver: it is stored as sent and has no effect on routing (`M-integrations`). A receiver MUST NOT store or log a `writeKey` (`M-write-key`); a library sends it only where the binding says.

### Fields of one call

| Field | Call | Kind | Rule |
|---|---|---|---|
| `event` | track | string | MUST NOT be empty and MUST be at most 200 characters, counted as Unicode code points (`M-track-event`) |
| `properties` | track, page, screen | object | Free to the application |
| `name` | page, screen | string | The page or screen's name |
| `category` | page, screen | string | The page or screen's category |
| `traits` | identify, group | object | Free to the application |
| `groupId` | group | string | MUST NOT be empty (`M-group-id`) |
| `previousId` | alias | string | MUST NOT be empty (`M-alias-previous-id`) |

The receiver derives a low-cardinality name for a track event from `event` (a *slug*, defined in the engineering spec) and rejects a name whose slug is empty, such as one made only of punctuation. A library MAY warn the application about such a name; it is still a well-formed message.

## Identity

- Every message MUST carry `userId` or `anonymousId` or both (`M-identity-least-one`).
- An `alias` message MUST carry `userId` (`M-alias-user-id`): the alias says "the earlier `previousId` is this user".
- `previousId` names the earlier identity, usually the `anonymousId` of the same visitor; it MUST be a non-empty string (`M-alias-previous-id`).
- A library MUST NOT invent a `userId`: the `userId` of a message MUST be one the application gave, in this call or in an earlier `identify` that the library remembers (`M-library-user-id`). Whether a library remembers it is its own, documented choice.
- A library that serves one visitor, such as a browser library, keeps an `anonymousId` and MUST add it to a call that has none (`M-library-anonymous-id`). A server-side library has none unless the application configures one, and MUST NOT make one up (`M-library-anonymous-id`): one shared id would merge unrelated users. A configured one is added like a stored one.

## Context

`context` is an object. OAE defines these keys; every other key passes through untouched, and a receiver MUST NOT reject a message for a context key it does not know (`M-context-open`).

| Key | Kind | Meaning | Rule |
|---|---|---|---|
| `sessionId` | string | Groups the calls of one visit | opaque, see below (`M-session-id`) |
| `traceparent`, `tracestate` | string | W3C Trace Context, when the sender cannot attach it to the request | MUST be a valid Trace Context value (`M-trace-context`) |
| `consent` | object | Category name to `true` or `false` | values MUST be booleans (`M-consent`) |
| `ip` | string | The caller's IP address, set by server-side libraries only | personal data, see Privacy (`M-context-ip`) |
| `oae` | object | Keys OAE reserves; today only `specVersion` | see [Format versioning](#format-versioning) (`M-oae-context`) |
| `page`, `library`, `device`, `os`, `network`, `app`, `locale`, `timezone`, `userAgent`, `referrer` and others | any | The circumstances a library observes | free |

`context.sessionId` MUST be opaque and MUST NOT be derived from `userId`, `anonymousId`, an email address or any other user identifier (`M-session-id`). It SHOULD change over time so that one visitor cannot be followed forever. An application may supply its own, such as a session id from another system.

`context.traceparent` MUST be a version `00` traceparent and `context.tracestate` MUST be a valid tracestate, both as W3C Trace Context defines them (`M-trace-context`). These keys are the fallback for a sender that cannot attach trace context to the request itself.

`context.consent` maps a free-form category name to a boolean; a value MUST be `true` or `false` (`M-consent`). The vocabulary of categories is the application's.

`context.ip` is personal data. A library running in a browser MUST NOT set it, because the browser cannot know it and the receiver can (`M-context-ip`). A server-side library may set it; the receiver removes it before storing unless the source is configured to keep it.

`context.oae` holds keys OAE reserves. A sender MUST NOT put keys other than `specVersion` in it (`M-oae-context`). `context.sessionId`, when present, MUST be a non-empty string (`M-session-id`).

## Privacy

The identifiers of a person (`userId`, `anonymousId`, `groupId`, `previousId`) and anything in `traits` and `properties` MAY be personal data; the standard traits carry a [privacy class](traits.md#privacy-classes). They travel in the message and are never copied into a receiver's envelope or logs; that is the receiver's duty, defined in the engineering spec. For a library:

- A library MUST NOT put a user identifier in `context.sessionId` (`M-session-id`, above).
- A library MUST NOT add identifiers the application did not give, apart from `anonymousId` (`M-library-user-id`, above).
- A library SHOULD let the application switch off the circumstances it observes automatically (page address, user agent, device), because they can be personal data.

## Format versioning

The format version is `"1.0"`. An OAE library MUST set `context.oae.specVersion` to `"1.0"` in every message it sends (`M-spec-version`). A foreign sender may leave it out.

| Value | Meaning |
|---|---|
| `"1.0"` | This document, as first published |
| absent | A foreign sender, or a library that predates the key |

A revision that only clarifies, or that adds an optional field, keeps the version. A change that makes a receiver reject what it accepted, or accept what it rejected, is breaking: it is published as a new major version, `"2.0"`, which the binding keeps apart from `1.x`; the old one keeps its meaning. A receiver MAY use `context.oae.specVersion` to tell revisions apart and MUST NOT reject a message only because the key is absent (`M-spec-version`).
