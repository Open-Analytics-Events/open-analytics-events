# OAE model (Java)

The [model](../../../spec/model.md) as a domain layer, in the package `io.openanalyticsevents.model`. It has no delivery, no HTTP, no JSON library and no protobuf runtime: the client and, later, the collector share it. The types are hand-written after the generated protobuf types of `oae-proto`, which are the model's single source ([ADR-007](../../../docs/adr/ADR-007-domain-model.md)); `CounterpartTest` fails when a field of the generated model has no counterpart here.

```java
import io.openanalyticsevents.model.Track;
import io.openanalyticsevents.model.Context;
import io.openanalyticsevents.model.traits.UserTraits;

client.identify(new Identify().userId("u1").traits(new UserTraits().email("e@x.io").plan("pro")));
client.track(new Track().userId("u1").event("Order Completed").property("revenue", 42));
client.track(new Track().anonymousId("a1").event("Signed up")
    .context(new Context().sessionId("s1").consent("marketing", true))
    .put("_metadata", Map.of("source", "crm")));
```

| Concept | Type |
| --- | --- |
| The calls, a closed set | The sealed abstract class `Call` and its six final classes `Identify`, `Track`, `Page`, `Screen`, `Group`, `Alias`, built with fluent setters |
| Identity | `Identity`, of a `UserId` and an `AnonymousId`: at least one |
| Value objects | `UserId`, `AnonymousId`, `MessageId`, `EventName`, `GroupId`, `PreviousId`, `SessionId`: records over a string |
| Context | `Context`: typed setters and getters for the keys OAE defines, `put` for any other |
| Traits | `UserTraits`, `GroupTraits`, `Address` and `Organization` ([spec/traits.md](../../../spec/traits.md)) |
| Open objects | `properties` and `integrations` stay `Map<String, Object>` |
| The message | `Message`: a call as it travels, with `messageId`, `sentAt` and `writeKey` |

A call never throws and checks nothing. A missing or empty field is data: `Rules.isSendable` says whether a call or a message passes the checks a library makes itself (`B-invalid-call`), and the client reports any other as `invalid`. The maps given to a call are kept as they are and read only when the client builds the message, inside its own guard.

`Calls.of(type, fields)` builds the typed call of a message's fields, for code that receives fields at run time (the TCK adapter does).
