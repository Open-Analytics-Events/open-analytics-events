package io.openanalyticsevents.receiver;

import static org.junit.jupiter.api.Assertions.assertEquals;

import io.openanalyticsevents.io.InMemorySink;
import io.openanalyticsevents.io.OaeEvent;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

class ReceiverTckTest {
  private final JsonMapper mapper = IngestSchemas.mapper();
  private final Path root = Path.of(System.getProperty("oae.repo.root"));
  private final Path cases = root.resolve("spec/tck/receiver/cases");
  private final JsonNode config = read(root.resolve("spec/tck/receiver/config.json"));

  @Test
  void messageCases() throws Exception {
    try (Stream<Path> files = Files.list(root.resolve("spec/tck/messages"))) {
      for (Path file : files.filter(p -> p.toString().endsWith(".json")).sorted().toList()) {
        JsonNode test = read(file);
        InMemorySink sink = new InMemorySink();
        OaeReceiver receiver =
            OaeReceiver.builder(Registry.load(root.resolve("registry")), sink)
                .source(
                    new Source(
                        config.path("sourceId").asString(),
                        config.path("writeKey").asString(),
                        Set.of(),
                        Source.UnplannedMode.QUARANTINE,
                        false,
                        Source.PiiAction.ALLOW))
                .partitionSecret(config.path("partitionSecret").asString())
                .build();
        ObjectNode body = ((ObjectNode) test.get("message")).deepCopy();
        Map<String, String> headers = new HashMap<>();
        headers.put("content-type", "application/json");
        if (body.path("writeKey").isString())
          body.put("writeKey", config.path("writeKey").asString());
        else headers.put("authorization", basic());
        String call = test.path("schema").asString();
        if (!test.path("valid").asBoolean() && !call.equals("batch") && !body.has("type")) {
          ObjectNode wrapper = mapper.createObjectNode();
          wrapper.set("batch", mapper.createArrayNode().add(body));
          body = wrapper;
          call = "batch";
        }
        var response =
            receiver
                .handle(
                    new ReceiverRequest(
                        "POST",
                        "/v1/" + call,
                        headers,
                        body.toString().getBytes(StandardCharsets.UTF_8)))
                .toCompletableFuture()
                .join();
        boolean rejected =
            response.status() == 400
                || response.status() == 422
                || (call.equals("batch")
                    && response.status() == 200
                    && readBytes(response.body()).path("rejected").size() > 0);
        assertEquals(
            test.path("valid").asBoolean(),
            response.status() == 200 && !rejected,
            file.getFileName() + ": " + new String(response.body()));
      }
    }
  }

  @Test
  void receiverCases() throws Exception {
    try (Stream<Path> files = Files.list(cases)) {
      for (Path file : files.filter(p -> p.toString().endsWith(".json")).sorted().toList()) {
        JsonNode test = read(file);
        if (!test.path("profile").asString().equals("core")) continue;
        InMemorySink sink = new InMemorySink();
        InMemorySink dlq = new InMemorySink();
        OaeReceiver receiver = receiver(sink, dlq, Source.UnplannedMode.QUARANTINE);
        JsonNode request = test.path("request");
        ObjectNode body =
            request.has("body")
                ? (ObjectNode) request.path("body").deepCopy()
                : mapper.createObjectNode();
        Map<String, String> headers = new HashMap<>();
        request
            .path("headers")
            .properties()
            .forEach(e -> headers.put(e.getKey(), e.getValue().asString()));
        String auth = request.path("auth").asString("basic");
        if (auth.equals("basic")) headers.put("authorization", basic());
        if (auth.equals("body")) body.put("writeKey", config.path("writeKey").asString());
        var response =
            receiver
                .handle(
                    new ReceiverRequest(
                        request.path("method").asString(),
                        request.path("path").asString(),
                        headers,
                        request.has("body")
                            ? body.toString().getBytes(StandardCharsets.UTF_8)
                            : new byte[0]))
                .toCompletableFuture()
                .join();
        assertEquals(
            test.path("expect").path("status").asInt(),
            response.status(),
            test.path("id").asString());
        if (test.path("expect").has("body"))
          assertEquals(
              test.path("expect").path("body"),
              readBytes(response.body()),
              test.path("id").asString());
        assertEquals(
            test.path("expect").path("events").size(),
            sink.events().size(),
            test.path("id").asString());
        for (JsonNode check : test.path("expect").path("timeChecks")) {
          OaeEvent event = sink.events().get(check.path("eventIndex").asInt());
          String receivedAt = readBytes(bytes(event.data())).path("receivedAt").asString();
          assertEquals(
              check.path("relation").asString().equals("offset")
                  ? check.path("offsetMs").asLong()
                  : 0L,
              Duration.between(Instant.parse(event.time()), Instant.parse(receivedAt)).toMillis(),
              test.path("id").asString());
        }
        for (int i = 0; i < sink.events().size(); i++) {
          JsonNode actual = stripTime(asJson(sink.events().get(i)));
          JsonNode expected = stripTime(test.path("expect").path("events").get(i).deepCopy());
          assertEquals(expected, actual, test.path("id").asString());
        }
      }
    }
  }

  private OaeReceiver receiver(InMemorySink sink, InMemorySink dlq, Source.UnplannedMode mode)
      throws Exception {
    var builder =
        OaeReceiver.builder(
                Registry.load(root.resolve("spec/tck/receiver/registry"), root.resolve("registry")),
                sink)
            .source(
                new Source(
                    config.path("sourceId").asString(),
                    config.path("writeKey").asString(),
                    Set.of(),
                    mode,
                    config.path("keepIp").asBoolean(),
                    Source.PiiAction.ALLOW))
            .partitionSecret(config.path("partitionSecret").asString());
    if (dlq != null) builder.deadLetterSink(dlq);
    return builder.build();
  }

  private static byte[] bytes(String text) {
    return text.getBytes(StandardCharsets.UTF_8);
  }

  private String basic() {
    return "Basic "
        + Base64.getEncoder()
            .encodeToString(
                (config.path("writeKey").asString() + ":").getBytes(StandardCharsets.UTF_8));
  }

  private JsonNode asJson(OaeEvent event) {
    ObjectNode json =
        mapper
            .createObjectNode()
            .put("specversion", "1.0")
            .put("id", event.id())
            .put("source", event.source())
            .put("type", event.type())
            .put("time", event.time())
            .put("datacontenttype", "application/json")
            .put("partitionkey", event.partitionKey());
    if (event.dataSchema() != null) json.put("dataschema", event.dataSchema());
    if (event.eventName() != null) json.put("eventname", event.eventName());
    if (event.sessionId() != null) json.put("sessionid", event.sessionId());
    if (event.traceParent() != null) json.put("traceparent", event.traceParent());
    if (event.traceState() != null) json.put("tracestate", event.traceState());
    json.set("data", readBytes(event.data().getBytes(StandardCharsets.UTF_8)));
    return json;
  }

  private static JsonNode stripTime(JsonNode value) {
    ObjectNode copy = ((ObjectNode) value).deepCopy();
    copy.remove("time");
    if (copy.path("data").isObject()) ((ObjectNode) copy.path("data")).remove("receivedAt");
    return copy;
  }

  private JsonNode read(Path path) {
    try {
      return mapper.readTree(path);
    } catch (Exception e) {
      throw new RuntimeException(e);
    }
  }

  private JsonNode readBytes(byte[] bytes) {
    try {
      return mapper.readTree(bytes);
    } catch (Exception e) {
      throw new RuntimeException(e);
    }
  }
}
