package io.openanalyticsevents.receiver;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.openanalyticsevents.io.InMemorySink;
import io.openanalyticsevents.io.OaeEvent;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;

/** Behaviour the collector has and the TCK does not cover. */
class ParityTest {
  private static final String ORIGIN = "https://app.example";
  private static final String TRACE = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
  private static final String OTHER = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
  private final InMemorySink sink = new InMemorySink();
  private final InMemorySink deadLetters = new InMemorySink();

  private static Registry registry() {
    try {
      return Registry.load(Path.of(System.getProperty("oae.repo.root"), "registry"));
    } catch (IOException e) {
      throw new IllegalStateException(e);
    }
  }

  private static Source source(Source.UnplannedMode mode) {
    return new Source("web-main", "secret", Set.of(ORIGIN), mode, false);
  }

  private OaeReceiver.Builder builder() {
    return OaeReceiver.builder(registry(), sink)
        .source(source(Source.UnplannedMode.ALLOW))
        .deadLetterSink(deadLetters)
        .partitionSecret("test-secret")
        .piiSecret("test-pii-secret");
  }

  private static ReceiverResponse send(
      OaeReceiver receiver, String method, String path, Map<String, String> headers, String body) {
    return receiver
        .handle(new ReceiverRequest(method, path, headers, body.getBytes(StandardCharsets.UTF_8)))
        .toCompletableFuture()
        .join();
  }

  private ReceiverResponse post(String path, String body) {
    return send(builder().build(), "POST", path, Map.of(), body);
  }

  private static String text(ReceiverResponse response) {
    return new String(response.body(), StandardCharsets.UTF_8);
  }

  private static final String IDENTIFY = "{\"userId\":\"u1\",\"writeKey\":\"secret\"}";

  @Test
  void generatedMessageIdIsUuidVersion7() {
    post("/v1/identify", IDENTIFY);
    assertEquals(7, java.util.UUID.fromString(sink.events().get(0).id()).version());
  }

  @Test
  void browserCanReadTheResponse() {
    var response =
        send(builder().build(), "POST", "/v1/identify", Map.of("Origin", ORIGIN), IDENTIFY);
    assertEquals(ORIGIN, response.headers().get("access-control-allow-origin"));
    assertEquals("Retry-After", response.headers().get("access-control-expose-headers"));
    var refused = send(builder().build(), "POST", "/v1/identify", Map.of("Origin", ORIGIN), "{}");
    assertEquals(401, refused.status());
  }

  @Test
  void traceContextIsValidatedAndHeadersDoNotApplyToBatchItems() {
    var headers = Map.of("traceparent", TRACE);
    send(
        builder().build(),
        "POST",
        "/v1/batch",
        headers,
        "{\"writeKey\":\"secret\",\"batch\":[{\"type\":\"identify\",\"userId\":\"u1\"},"
            + "{\"type\":\"identify\",\"userId\":\"u2\",\"context\":{\"traceparent\":\""
            + OTHER
            + "\"}}]}");
    assertNull(sink.events().get(0).traceParent());
    assertEquals(OTHER, sink.events().get(1).traceParent());
    sink.clear();
    send(
        builder().build(),
        "POST",
        "/v1/identify",
        Map.of("traceparent", "nonsense"),
        "{\"userId\":\"u1\",\"writeKey\":\"secret\",\"context\":{\"traceparent\":\""
            + OTHER
            + "\",\"tracestate\":\"a=1\"}}");
    assertEquals(OTHER, sink.events().get(0).traceParent());
    assertEquals("a=1", sink.events().get(0).traceState());
  }

  @Test
  void batchItemThatIsNoObjectIsRejectedByIndex() {
    var response =
        post(
            "/v1/batch",
            "{\"writeKey\":\"secret\",\"batch\":[1,{\"type\":\"identify\",\"userId\":\"u1\"}]}");
    assertEquals(200, response.status(), text(response));
    assertTrue(text(response).contains("{\"index\":0,\"code\":\"invalid_shape\"}"));
  }

  @Test
  void trailingContentIsInvalidJson() {
    assertEquals(400, post("/v1/identify", IDENTIFY + " junk").status());
  }

  @Test
  void exactNumbersSurvive() {
    post(
        "/v1/identify",
        "{\"userId\":\"u1\",\"writeKey\":\"secret\",\"traits\":{\"a\":1.50,"
            + "\"b\":12345678901234567890,\"c\":0.10000000000000000001}}");
    String data = sink.events().get(0).data();
    assertTrue(data.contains("\"a\":1.50"), data);
    assertTrue(data.contains("12345678901234567890"), data);
    assertTrue(data.contains("0.10000000000000000001"), data);
  }

  @Test
  void otherAuthorizationSchemeDoesNotFallBackToTheBody() {
    var response =
        send(
            builder().build(),
            "POST",
            "/v1/identify",
            Map.of("authorization", "Bearer x"),
            IDENTIFY);
    assertEquals(401, response.status());
  }

  @Test
  void timeOutsideRfc3339FallsBackToReceivedAt() {
    var clock = Clock.fixed(Instant.parse("2026-12-12T10:00:00Z"), ZoneOffset.UTC);
    send(
        builder().clock(clock).build(),
        "POST",
        "/v1/identify",
        Map.of(),
        "{\"userId\":\"u1\",\"writeKey\":\"secret\",\"timestamp\":\"0001-01-01T00:00:00Z\","
            + "\"sentAt\":\"9999-01-01T00:00:00Z\"}");
    assertEquals("2026-12-12T10:00:00.000Z", sink.events().get(0).time());
  }

  @Test
  void quarantinedEventsCarryTheReason() {
    var receiver =
        OaeReceiver.builder(registry(), sink)
            .source(source(Source.UnplannedMode.QUARANTINE))
            .deadLetterSink(deadLetters)
            .partitionSecret("test-secret")
            .piiSecret("test-pii-secret")
            .build();
    send(
        receiver,
        "POST",
        "/v1/track",
        Map.of(),
        "{\"event\":\"Anything\",\"userId\":\"u1\",\"writeKey\":\"secret\"}");
    OaeEvent event = deadLetters.events().get(0);
    assertEquals("unplanned_event", event.extensions().get("dlqreason"));
  }

  @Test
  void sinkThatThrowsOrReturnsNothingIs503() {
    var throwing =
        OaeReceiver.builder(
                registry(),
                events -> {
                  throw new IllegalStateException("down");
                })
            .source(source(Source.UnplannedMode.ALLOW))
            .partitionSecret("test-secret")
            .piiSecret("test-pii-secret")
            .build();
    assertEquals(503, send(throwing, "POST", "/v1/identify", Map.of(), IDENTIFY).status());
    var empty =
        OaeReceiver.builder(registry(), events -> null)
            .source(source(Source.UnplannedMode.ALLOW))
            .partitionSecret("test-secret")
            .piiSecret("test-pii-secret")
            .build();
    assertEquals(503, send(empty, "POST", "/v1/identify", Map.of(), IDENTIFY).status());
  }

  @Test
  void timeoutLeavesTheSinksOwnFutureAlone() {
    var pending = new CompletableFuture<Void>();
    var receiver =
        OaeReceiver.builder(registry(), events -> pending)
            .source(source(Source.UnplannedMode.ALLOW))
            .partitionSecret("test-secret")
            .piiSecret("test-pii-secret")
            .sinkTimeout(java.time.Duration.ofMillis(10))
            .build();
    assertEquals(503, send(receiver, "POST", "/v1/identify", Map.of(), IDENTIFY).status());
    assertFalse(pending.isDone());
  }

  @Test
  void wrongMethodNamesTheAllowedOnes() {
    var response = send(builder().build(), "GET", "/v1/track", Map.of(), "");
    assertEquals(405, response.status());
    assertEquals("POST, OPTIONS", response.headers().get("allow"));
    assertTrue(text(response).contains("Method Not Allowed"), text(response));
    assertEquals(405, send(builder().build(), "POST", "/healthz", Map.of(), "").status());
  }

  @Test
  void unusableConfigurationFailsAtBuild() {
    var noSecret = OaeReceiver.builder(registry(), sink).source(source(Source.UnplannedMode.ALLOW));
    assertThrows(IllegalStateException.class, noSecret::build);
    var sharedKey =
        builder().source(new Source("b", "secret", Set.of(), Source.UnplannedMode.ALLOW, false));
    assertThrows(IllegalStateException.class, sharedKey::build);
    assertThrows(
        IllegalArgumentException.class,
        () -> new Source("web", "", Set.of(), Source.UnplannedMode.ALLOW, false));
  }

  @Test
  void writeKeyIsNotPrinted() {
    assertFalse(source(Source.UnplannedMode.ALLOW).toString().contains("secret"));
  }

  @Test
  void dateOnlySunsetIsReadAsWritten() throws Exception {
    var zone = java.util.TimeZone.getDefault();
    java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("America/Los_Angeles"));
    try {
      var root = Path.of(System.getProperty("oae.repo.root"));
      var loaded =
          Registry.load(
              root.resolve("server/java/oae-receiver/src/test/resources/registry-sunset"),
              root.resolve("registry"));
      var data = IngestSchemas.mapper().readTree("{\"userId\":\"u1\",\"event\":\"Old\"}");
      assertTrue(loaded.validateTrack("old", data, LocalDate.of(2027, 3, 1)).matched());
      assertFalse(loaded.validateTrack("old", data, LocalDate.of(2027, 3, 2)).matched());
    } finally {
      java.util.TimeZone.setDefault(zone);
    }
  }

  @Test
  void headerMapMayBeMutable() {
    var headers = new HashMap<String, String>();
    headers.put("Content-Type", "text/plain; charset=UTF-8");
    assertEquals(200, send(builder().build(), "POST", "/v1/identify", headers, IDENTIFY).status());
  }
}
