package io.openanalyticsevents.receiver;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.openanalyticsevents.io.InMemorySink;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;

class DeliveryAndBoundaryTest {
  private final Path root = Path.of(System.getProperty("oae.repo.root"));

  @Test
  void quarantineUsesOnlyDeadLetterSink() throws Exception {
    var sink = new InMemorySink();
    var dlq = new InMemorySink();
    var receiver = receiver(sink, Source.UnplannedMode.QUARANTINE, dlq);
    assertEquals(200, postDirect(receiver).status());
    assertEquals(0, sink.events().size());
    assertEquals(1, dlq.events().size());
  }

  @Test
  void quarantineWithoutDeadLetterIsDroppedAndCounted() throws Exception {
    var sink = new InMemorySink();
    var receiver = receiver(sink, Source.UnplannedMode.QUARANTINE, null);
    assertEquals(200, postDirect(receiver).status());
    assertEquals(0, sink.events().size());
    assertEquals(1, receiver.quarantineDropped());
  }

  @Test
  void deadLetterFailureIs503() throws Exception {
    var sink = new InMemorySink();
    var receiver =
        OaeReceiver.builder(Registry.load(root.resolve("registry")), sink)
            .source(
                new Source("web-main", "secret", Set.of(), Source.UnplannedMode.QUARANTINE, false))
            .deadLetterSink(events -> CompletableFuture.failedFuture(new RuntimeException("no")))
            .partitionSecret("test-secret")
            .piiSecret("test-pii-secret")
            .build();
    assertEquals(503, postDirect(receiver).status());
    assertEquals(0, sink.events().size());
  }

  @Test
  void modulesDoNotImportServerOrStorage() throws Exception {
    Path server = root.resolve("server/java");
    String ioPom = Files.readString(server.resolve("oae-io/pom.xml"));
    var dependency = java.util.regex.Pattern.compile("(?s)<dependency>.*?</dependency>");
    dependency
        .matcher(ioPom)
        .results()
        .forEach(match -> assertTrue(match.group().contains("<scope>test</scope>"), match.group()));
    try (var files = Files.walk(server)) {
      for (Path file :
          files
              .filter(p -> p.toString().contains("/src/main/") && p.toString().endsWith(".java"))
              .toList()) {
        String source = Files.readString(file);
        // The DuckDB sink is the one module that stores events.
        String storage =
            file.startsWith(server.resolve("oae-io-duckdb")) ? "" : "|java\\.sql|org\\.duckdb";
        assertFalse(
            source.matches(
                "(?s).*import\\s+(com\\.sun\\.net\\.httpserver|jakarta\\.servlet|org\\.springframework"
                    + storage
                    + ").*"),
            file.toString());
        if (file.startsWith(server.resolve("oae-io")))
          assertFalse(source.contains("io.openanalyticsevents.receiver"));
      }
    }
  }

  @Test
  void testOnlyHttpHostRunsReceiver() throws Exception {
    var receiver = receiver(new InMemorySink(), Source.UnplannedMode.ALLOW, null);
    var server = com.sun.net.httpserver.HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    server.createContext(
        "/",
        exchange -> {
          byte[] body = exchange.getRequestBody().readAllBytes();
          var request =
              new ReceiverRequest(
                  exchange.getRequestMethod(),
                  exchange.getRequestURI().getPath(),
                  exchange.getRequestHeaders().entrySet().stream()
                      .collect(
                          java.util.stream.Collectors.toMap(
                              e -> e.getKey().toLowerCase(), e -> e.getValue().get(0))),
                  body);
          var response = receiver.handle(request).toCompletableFuture().join();
          response
              .headers()
              .forEach((name, value) -> exchange.getResponseHeaders().set(name, value));
          exchange.sendResponseHeaders(response.status(), response.body().length);
          exchange.getResponseBody().write(response.body());
          exchange.close();
        });
    server.start();
    try {
      var request =
          HttpRequest.newBuilder(
                  URI.create("http://127.0.0.1:" + server.getAddress().getPort() + "/v1/track"))
              .header("content-type", "application/json")
              .POST(
                  HttpRequest.BodyPublishers.ofString(
                      "{\"type\":\"track\",\"event\":\"Anything\",\"anonymousId\":\"a1\",\"writeKey\":\"secret\"}"))
              .build();
      assertEquals(
          200,
          HttpClient.newHttpClient()
              .send(request, HttpResponse.BodyHandlers.ofString())
              .statusCode());
    } finally {
      server.stop(0);
    }
  }

  private OaeReceiver receiver(InMemorySink sink, Source.UnplannedMode mode, InMemorySink dlq)
      throws Exception {
    var builder =
        OaeReceiver.builder(Registry.load(root.resolve("registry")), sink)
            .source(new Source("web-main", "secret", Set.of(), mode, false))
            .partitionSecret("test-secret")
            .piiSecret("test-pii-secret");
    if (dlq != null) builder.deadLetterSink(dlq);
    return builder.build();
  }

  private ReceiverResponse postDirect(OaeReceiver receiver) {
    return receiver
        .handle(
            new ReceiverRequest(
                "POST",
                "/v1/track",
                java.util.Map.of(),
                "{\"type\":\"track\",\"event\":\"Anything\",\"anonymousId\":\"a1\",\"writeKey\":\"secret\"}"
                    .getBytes(StandardCharsets.UTF_8)))
        .toCompletableFuture()
        .join();
  }
}
