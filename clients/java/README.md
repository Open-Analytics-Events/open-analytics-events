# OAE Java client

`oae-client` is the default Java 17 client, with Jackson 3 JSON and `java.net.http`. `oae-client-core` contains the delivery queue and public transport/codec contracts without a JSON library. Calls are the typed objects of [`oae-model`](oae-model/README.md), the domain layer of the [model](../../spec/model.md).

```java
import io.openanalyticsevents.client.OaeClient;
import io.openanalyticsevents.model.Track;
import java.net.URI;

try (var client = OaeClient.builder(URI.create("https://collect.example"), "write_key").build()) {
  client.track(new Track().userId("user-1").event("Order Completed").property("revenue", 42));
}
```

The six calls are `client.identify(new Identify()…)`, `track`, `page`, `screen`, `group` and `alias`, each taking its own type; `client.call(anyCall)` takes any of them. Their fields are set with fluent setters that return the call (`userId`, `anonymousId`, `timestamp`, `context`, `integrations`, then the call's own: `event` and `property` for a track, `groupId` and `traits` for a group, `name`, `category` and `property` for a page or a screen, `previousId` for an alias, `traits` for an identify). `put(field, value)` adds a field the model does not name, and `Calls.of(type, fields)` builds a call from the fields of a message when code receives them at run time.

Settings go through the builder:

```java
var client =
    OaeClient.builder(URI.create("https://collect.example"), "write_key")
        .auth(HttpJsonTransport.Auth.BODY) // default: BASIC
        .contentType("text/plain") // default: application/json
        .requestTimeout(Duration.ofSeconds(5)) // default: 10 s
        .codec(myCodec) // default: Jackson 3
        .options(options -> options.maxBatchSize(50).onReport(report -> log(report)))
        .build();
```

Close the client before the process ends: it sends in the background, and what is still queued at exit is lost.

`onReport` is called one report at a time, on the thread that made the call or on a background thread. Keep it quick, and do not block in it: waiting there for `close()` or `flush()` never returns.

Maps, collections, arrays, strings and times in a call are copied when the call is made. Other objects are encoded when they are sent, so do not change them afterwards. A call never throws for a bad value, and neither do the setters of `oae-model`: a call without a field it needs is reported `invalid`.

Calls do not throw for unsendable messages. Configure `onReport` with `options` on the builder to receive each message outcome. Server-side clients do not invent an `anonymousId`; configure one only when the process represents one visitor.

## Session and trace context

A server handles many sessions at once, so both are read at each call, on the calling thread:

```java
options -> options
    .sessionId(() -> currentRequest.sessionId())
    .traceparent(() -> currentRequest.traceparent())
```

A `null` or empty value leaves the field out. A `context` given with the call wins.

## Writing a JSON codec

Implement `io.openanalyticsevents.client.core.JsonCodec` with `toJson(Object)` and `fromJson(String)` and pass it to `OaeClient.builder(…).codec(…)`. To leave Jackson off the classpath, depend on `oae-client-core` alone: construct `HttpJsonTransport` with your codec and an `HttpSend`, and pass that transport to `ClientOptions` and `Client`. The core module has no JSON dependency. Jackson 3 is used only by `oae-client`; Apache Fory is another codec technology to evaluate when a binary binding is needed, but no Fory integration is included in M1.
