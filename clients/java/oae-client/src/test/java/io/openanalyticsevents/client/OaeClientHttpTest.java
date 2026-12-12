package io.openanalyticsevents.client;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import io.openanalyticsevents.client.core.HttpJsonTransport;
import io.openanalyticsevents.client.core.JsonCodec;
import io.openanalyticsevents.client.core.Report;
import io.openanalyticsevents.model.Page;
import io.openanalyticsevents.model.Track;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

class OaeClientHttpTest {
  private final JacksonJsonCodec json = new JacksonJsonCodec();
  private HttpServer server;

  @AfterEach
  void stopServer() {
    if (server != null) server.stop(0);
  }

  @Test
  void sendsBatchWithBasicAuthAndRetries503WithRetryAfter() throws IOException {
    List<Received> received = new CopyOnWriteArrayList<>();
    List<Report> reports = new CopyOnWriteArrayList<>();
    server =
        stub(exchange -> {
          received.add(receive(exchange));
          int status = received.size() == 1 ? 503 : 200;
          if (status == 503) exchange.getResponseHeaders().add("Retry-After", "0");
          answer(exchange, status, "{\"success\":true}");
        });
    OaeClient client =
        OaeClient.builder(address(), "test_key")
            .options(options -> options.maxRetries(1).onReport(reports::add))
            .build();
    client.track(new Track().userId("user-1").event("Order Completed"));
    client.close();
    assertEquals(2, received.size());
    assertEquals("/v1/batch", received.get(0).path());
    assertEquals(
        "Basic " + Base64.getEncoder().encodeToString("test_key:".getBytes(StandardCharsets.UTF_8)),
        received.get(0).authorization());
    assertEquals(received.get(0).body(), received.get(1).body());
    Map<String, Object> body = object(json.fromJson(received.get(0).body()));
    Map<String, Object> message = object(((List<Object>) body.get("batch")).get(0));
    assertFalse(body.containsKey("writeKey"));
    assertFalse(message.containsKey("anonymousId"));
    assertEquals("oae-client", object(object(message.get("context")).get("library")).get("name"));
    assertEquals(List.of("delivered"), reports.stream().map(Report::code).toList());
  }

  @Test
  void requestTimeoutBecomesRetryableFailure() throws IOException {
    List<Report> reports = new CopyOnWriteArrayList<>();
    server =
        stub(exchange -> {
          try {
            Thread.sleep(100);
          } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
          }
          answer(exchange, 200, "{\"success\":true}");
        });
    OaeClient client =
        OaeClient.builder(address(), "test_key")
            .options(options -> options.maxRetries(0).onReport(reports::add))
            .requestTimeout(Duration.ofMillis(10))
            .build();
    client.page(new Page().userId("user-1"));
    client.close();
    assertEquals(List.of("retries_exhausted"), reports.stream().map(Report::code).toList());
    assertTrue(reports.get(0).detail().contains("HttpTimeout"));
  }

  @Test
  void keepsThePathOfTheReceiverAddress() throws IOException {
    List<String> paths = new CopyOnWriteArrayList<>();
    server =
        stub(exchange -> {
          paths.add(exchange.getRequestURI().getPath());
          answer(exchange, 200, "{\"success\":true}");
        });
    try (OaeClient client = new OaeClient(URI.create(address() + "/collect/"), "test_key")) {
      client.page(new Page().userId("user-1"));
    }
    assertEquals(List.of("/collect/v1/batch"), paths);
  }

  @Test
  void builderSetsAuthContentTypeAndCodecAndKeepsTheLibraryContext() throws IOException {
    List<Received> requests = new CopyOnWriteArrayList<>();
    List<String> types = new CopyOnWriteArrayList<>();
    List<Object> encoded = new CopyOnWriteArrayList<>();
    server =
        stub(exchange -> {
          types.add(exchange.getRequestHeaders().getFirst("Content-Type"));
          requests.add(receive(exchange));
          answer(exchange, 200, "{\"success\":true}");
        });
    JacksonJsonCodec jackson = new JacksonJsonCodec();
    JsonCodec codec =
        new JsonCodec() {
          @Override
          public String toJson(Object value) {
            encoded.add(value);
            return jackson.toJson(value);
          }

          @Override
          public Object fromJson(String value) {
            return jackson.fromJson(value);
          }
        };
    try (OaeClient client =
        OaeClient.builder(address(), "test_key")
            .auth(HttpJsonTransport.Auth.BODY)
            .contentType("text/plain")
            .codec(codec)
            .options(options -> options.maxBatchSize(1))
            .options(options -> options.anonymousId("visitor"))
            .build()) {
      client.page(new Page());
    }
    assertEquals(List.of("text/plain"), types);
    assertNull(requests.get(0).authorization());
    Map<String, Object> body = object(jackson.fromJson(requests.get(0).body()));
    assertEquals("test_key", body.get("writeKey"));
    Map<String, Object> message = object(((List<?>) body.get("batch")).get(0));
    assertEquals("visitor", message.get("anonymousId"));
    assertEquals("oae-client", object(object(message.get("context")).get("library")).get("name"));
    assertFalse(encoded.isEmpty());
  }

  @Test
  void builderRefusesSettingsTheBindingDoesNotAllow() {
    OaeClient.Builder builder = OaeClient.builder(URI.create("http://127.0.0.1:1"), "test_key");
    assertThrows(IllegalArgumentException.class, () -> builder.contentType("text/html"));
    assertThrows(IllegalArgumentException.class, () -> builder.requestTimeout(Duration.ZERO));
  }

  private HttpServer stub(com.sun.net.httpserver.HttpHandler handler) throws IOException {
    HttpServer value = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    value.createContext("/", handler);
    value.start();
    return value;
  }

  private URI address() {
    return URI.create("http://127.0.0.1:" + server.getAddress().getPort());
  }

  private static Received receive(HttpExchange exchange) throws IOException {
    return new Received(
        exchange.getRequestURI().getPath(),
        exchange.getRequestHeaders().getFirst("Authorization"),
        new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
  }

  private static void answer(HttpExchange exchange, int status, String body) throws IOException {
    byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
    exchange.getResponseHeaders().add("Content-Type", "application/json");
    exchange.sendResponseHeaders(status, bytes.length);
    exchange.getResponseBody().write(bytes);
    exchange.close();
  }

  @SuppressWarnings("unchecked")
  private static Map<String, Object> object(Object value) {
    return (Map<String, Object>) value;
  }

  private record Received(String path, String authorization, String body) {}
}
