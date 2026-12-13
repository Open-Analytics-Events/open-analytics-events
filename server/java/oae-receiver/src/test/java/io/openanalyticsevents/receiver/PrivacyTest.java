package io.openanalyticsevents.receiver;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.openanalyticsevents.io.InMemorySink;
import io.openanalyticsevents.io.OaeEvent;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.logging.Handler;
import java.util.logging.Level;
import java.util.logging.LogRecord;
import java.util.logging.Logger;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

class PrivacyTest {
  private final JsonMapper mapper = IngestSchemas.mapper();
  private final Path root = Path.of(System.getProperty("oae.repo.root"));
  private final Path fixtureDir = root.resolve("server/fixtures/privacy");

  @Test
  void sharedPrivacyFixturesMatchCollector() throws Exception {
    JsonNode fixture = mapper.readTree(fixtureDir.resolve("cases.json"));
    JsonNode config = fixture.path("config");
    Registry registry = Registry.load(fixtureDir.resolve("registry"));
    String auth =
        "Basic "
            + Base64.getEncoder()
                .encodeToString(
                    (config.path("writeKey").asString() + ":").getBytes(StandardCharsets.UTF_8));

    for (JsonNode testCase : fixture.path("cases")) {
      String id = testCase.path("id").asString();
      Source.PiiAction piiAction =
          Source.PiiAction.valueOf(testCase.path("piiAction").asString().toUpperCase(Locale.ROOT));
      Source.UnplannedMode unplannedMode =
          Source.UnplannedMode.valueOf(
              testCase.path("unplannedMode").asString().toUpperCase(Locale.ROOT));
      InMemorySink sink = new InMemorySink();
      InMemorySink dlq = new InMemorySink();
      OaeReceiver receiver =
          OaeReceiver.builder(registry, sink)
              .source(
                  new Source(
                      config.path("sourceId").asString(),
                      config.path("writeKey").asString(),
                      Set.of(),
                      unplannedMode,
                      false,
                      piiAction))
              .deadLetterSink(dlq)
              .partitionSecret(config.path("partitionSecret").asString())
              .piiSecret(config.path("piiSecret").asString())
              .build();

      ReceiverResponse response =
          receiver
              .handle(
                  new ReceiverRequest(
                      "POST",
                      testCase.path("path").asString(),
                      Map.of("authorization", auth, "content-type", "application/json"),
                      testCase.path("body").toString().getBytes(StandardCharsets.UTF_8)))
              .toCompletableFuture()
              .join();

      JsonNode expect = testCase.path("expect");
      assertEquals(expect.path("status").asInt(), response.status(), id);
      assertEquals(expect.path("consentDropped").asLong(), receiver.consentDropped(), id);
      if (expect.has("consentCategory")) {
        String category = expect.path("consentCategory").asString();
        assertEquals(expect.path("consentDropped").asLong(), receiver.consentDropped(category), id);
        assertEquals(
            Map.of(category, expect.path("consentDropped").asLong()),
            receiver.consentDroppedByCategory(),
            id);
      }

      assertEventsEqual(expect.path("events"), sink.events(), id + " events");
      assertEventsEqual(expect.path("deadLetters"), dlq.events(), id + " deadLetters");
    }
  }

  /** Node writes U+FFFD for an unpaired surrogate, and both receivers must hash the same bytes. */
  @Test
  void hashesAnUnpairedSurrogateAsTheCollectorDoes() throws Exception {
    InMemorySink sink = new InMemorySink();
    OaeReceiver receiver =
        OaeReceiver.builder(Registry.load(fixtureDir.resolve("registry")), sink)
            .source(new Source("web", "wk", Set.of(), Source.UnplannedMode.ALLOW, false))
            .partitionSecret("part")
            .piiSecret("pii")
            .build();
    String body = "{\"writeKey\":\"wk\",\"userId\":\"u1\",\"traits\":{\"email\":\"a\\ud800b\"}}";
    var response =
        receiver
            .handle(
                new ReceiverRequest(
                    "POST", "/v1/identify", Map.of(), body.getBytes(StandardCharsets.UTF_8)))
            .toCompletableFuture()
            .join();

    assertEquals(200, response.status());
    Mac mac = Mac.getInstance("HmacSHA256");
    mac.init(new SecretKeySpec("pii".getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
    assertEquals(
        HexFormat.of().formatHex(mac.doFinal("a\uFFFDb".getBytes(StandardCharsets.UTF_8))),
        mapper.readTree(sink.events().get(0).data()).path("traits").path("email").asString());
  }

  @Test
  void hashingSourceWithoutPiiSecretFailsAtBuild() throws Exception {
    Registry registry = Registry.load(fixtureDir.resolve("registry"));
    InMemorySink sink = new InMemorySink();

    var defaultHash =
        OaeReceiver.builder(registry, sink)
            .source(new Source("web", "wk", Set.of(), Source.UnplannedMode.ALLOW, false))
            .partitionSecret("part");
    assertThrows(IllegalStateException.class, defaultHash::build);

    var explicitHash =
        OaeReceiver.builder(registry, sink)
            .source(
                new Source(
                    "web",
                    "wk",
                    Set.of(),
                    Source.UnplannedMode.ALLOW,
                    false,
                    Source.PiiAction.HASH))
            .partitionSecret("part");
    assertThrows(IllegalStateException.class, explicitHash::build);

    // DROP and ALLOW do not need a PII secret.
    OaeReceiver.builder(registry, sink)
        .source(
            new Source(
                "web", "wk", Set.of(), Source.UnplannedMode.ALLOW, false, Source.PiiAction.DROP))
        .partitionSecret("part")
        .build();
    OaeReceiver.builder(registry, sink)
        .source(
            new Source(
                "web", "wk", Set.of(), Source.UnplannedMode.ALLOW, false, Source.PiiAction.ALLOW))
        .partitionSecret("part")
        .build();
  }

  @Test
  void logsHoldNoPropertyOrTraitValues() throws Exception {
    Registry registry = Registry.load(fixtureDir.resolve("registry"));
    Logger logger = Logger.getLogger(OaeReceiver.class.getName());
    List<String> messages = new CopyOnWriteArrayList<>();
    Handler capture =
        new Handler() {
          @Override
          public void publish(LogRecord record) {
            if (record.getMessage() != null) messages.add(record.getMessage());
            if (record.getThrown() != null) messages.add(record.getThrown().toString());
            if (record.getParameters() != null) {
              for (Object param : record.getParameters()) {
                if (param != null) messages.add(param.toString());
              }
            }
          }

          @Override
          public void flush() {}

          @Override
          public void close() {}
        };
    Level before = logger.getLevel();
    logger.addHandler(capture);
    logger.setLevel(Level.ALL);
    try {
      String secretContact = "secret-contact-value@example.test";
      String secretEmail = "secret-trait-email@example.test";
      OaeReceiver receiver =
          OaeReceiver.builder(
                  registry,
                  events -> {
                    throw new RuntimeException("boom " + secretContact);
                  })
              .source(
                  new Source(
                      "web-main",
                      "wk_log",
                      Set.of(),
                      Source.UnplannedMode.QUARANTINE,
                      false,
                      Source.PiiAction.HASH))
              .partitionSecret("part")
              .piiSecret("pii")
              .build();

      String body =
          "{\"type\":\"track\",\"userId\":\"u1\",\"writeKey\":\"wk_log\","
              + "\"event\":\"Order Completed\","
              + "\"properties\":{\"order_id\":\"o1\",\"revenue\":1,\"currency\":\"EUR\","
              + "\"item_count\":1,\"contact\":\""
              + secretContact
              + "\"},"
              + "\"context\":{\"traits\":{\"email\":\""
              + secretEmail
              + "\"}}}";
      receiver
          .handle(
              new ReceiverRequest(
                  "POST", "/v1/track", Map.of(), body.getBytes(StandardCharsets.UTF_8)))
          .toCompletableFuture()
          .join();

      for (String msg : messages) {
        assertFalse(msg.contains(secretContact), "log leaked property value: " + msg);
        assertFalse(msg.contains(secretEmail), "log leaked trait value: " + msg);
      }
      assertTrue(messages.stream().anyMatch(m -> m.contains("A sink failed")));
    } finally {
      logger.removeHandler(capture);
      logger.setLevel(before);
    }
  }

  private void assertEventsEqual(
      JsonNode expectedArray, List<OaeEvent> actualEvents, String label) {
    assertEquals(expectedArray.size(), actualEvents.size(), label + " count");
    for (int i = 0; i < actualEvents.size(); i++) {
      JsonNode actual = stripTime(asJson(actualEvents.get(i)));
      JsonNode expected = stripTime((ObjectNode) expectedArray.get(i).deepCopy());
      assertEquals(expected, actual, label + "[" + i + "]");
    }
  }

  private ObjectNode asJson(OaeEvent event) {
    ObjectNode node = mapper.createObjectNode();
    node.put("specversion", "1.0");
    node.put("id", event.id());
    node.put("source", event.source());
    node.put("type", event.type());
    node.put("time", event.time());
    node.put("datacontenttype", "application/json");
    if (event.dataSchema() != null) node.put("dataschema", event.dataSchema());
    node.put("partitionkey", event.partitionKey());
    if (event.eventName() != null) node.put("eventname", event.eventName());
    if (event.sessionId() != null) node.put("sessionid", event.sessionId());
    if (event.traceParent() != null) node.put("traceparent", event.traceParent());
    if (event.traceState() != null) node.put("tracestate", event.traceState());
    event.extensions().forEach(node::put);
    node.set("data", mapper.readTree(event.data()));
    return node;
  }

  private static ObjectNode stripTime(ObjectNode event) {
    event.remove("time");
    if (event.get("data") instanceof ObjectNode data) data.remove("receivedAt");
    return event;
  }
}
