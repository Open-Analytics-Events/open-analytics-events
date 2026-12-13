package io.openanalyticsevents.receiver;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.openanalyticsevents.io.InMemorySink;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Base64;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class OaeReceiverTest {
  private InMemorySink sink;
  private OaeReceiver receiver;

  @BeforeEach
  void setUp() throws Exception {
    sink = new InMemorySink();
    receiver =
        OaeReceiver.builder(
                Registry.load(Path.of(System.getProperty("oae.repo.root"), "registry")), sink)
            .source(
                new Source(
                    "web-main",
                    "secret",
                    Set.of("https://app.example"),
                    Source.UnplannedMode.ALLOW,
                    false))
            .partitionSecret("test-secret")
            .piiSecret("test-pii-secret")
            .build();
  }

  private ReceiverResponse post(String path, String body) {
    return receiver
        .handle(
            new ReceiverRequest(
                "POST",
                path,
                Map.of(
                    "authorization",
                    "Basic "
                        + Base64.getEncoder()
                            .encodeToString("secret:".getBytes(StandardCharsets.UTF_8)),
                    "content-type",
                    "application/json"),
                body.getBytes(StandardCharsets.UTF_8)))
        .toCompletableFuture()
        .join();
  }

  @Test
  void acceptsValidSingleCall() {
    var response = post("/v1/identify", "{\"userId\":\"u1\"}");
    assertEquals(200, response.status());
    assertEquals(1, sink.events().size());
  }

  @Test
  void malformedJsonIs400() {
    assertEquals(400, post("/v1/identify", "{").status());
  }

  @Test
  void unknownKeyIs401() {
    var request =
        new ReceiverRequest(
            "POST",
            "/v1/identify",
            Map.of(),
            "{\"userId\":\"u1\",\"writeKey\":\"bad\"}".getBytes(StandardCharsets.UTF_8));
    assertEquals(401, receiver.handle(request).toCompletableFuture().join().status());
  }

  @Test
  void disallowedOriginIs403() {
    var request =
        new ReceiverRequest(
            "POST",
            "/v1/identify",
            Map.of(
                "origin",
                "https://bad.example",
                "authorization",
                "Basic " + Base64.getEncoder().encodeToString("secret:".getBytes())),
            "{\"userId\":\"u1\"}".getBytes());
    assertEquals(403, receiver.handle(request).toCompletableFuture().join().status());
  }

  @Test
  void oversizedBodyIs413() {
    var limited =
        OaeReceiver.builder(receiverRegistry(), sink)
            .source(new Source("web-main", "secret", Set.of(), Source.UnplannedMode.ALLOW, false))
            .maxMessageBytes(4)
            .partitionSecret("test-secret")
            .piiSecret("test-pii-secret")
            .build();
    assertEquals(
        413,
        limited
            .handle(new ReceiverRequest("POST", "/v1/identify", Map.of(), "12345".getBytes()))
            .toCompletableFuture()
            .join()
            .status());
  }

  @Test
  void invalidShapeIs422() {
    assertEquals(422, post("/v1/identify", "{}").status());
  }

  @Test
  void invalidBatchItemIsReported() {
    var response =
        post(
            "/v1/batch",
            "{\"batch\":[{\"type\":\"identify\"},{\"type\":\"identify\",\"userId\":\"u1\"}]}");
    assertEquals(200, response.status());
    assertTrue(
        new String(response.body())
            .contains("\"rejected\":[{\"index\":0,\"code\":\"invalid_shape\"}]"));
    assertEquals(1, sink.events().size());
  }

  @Test
  void sinkFailureIs503WithRetryAfter() {
    var failing =
        OaeReceiver.builder(
                receiverRegistry(),
                events -> CompletableFuture.failedFuture(new RuntimeException("no")))
            .source(new Source("web-main", "secret", Set.of(), Source.UnplannedMode.ALLOW, false))
            .partitionSecret("test-secret")
            .piiSecret("test-pii-secret")
            .build();
    var response =
        failing
            .handle(
                new ReceiverRequest(
                    "POST",
                    "/v1/identify",
                    Map.of(),
                    "{\"userId\":\"u1\",\"writeKey\":\"secret\"}".getBytes()))
            .toCompletableFuture()
            .join();
    assertEquals(503, response.status());
    assertEquals("5", response.headers().get("retry-after"));
  }

  @Test
  void sinkTimeoutIs503() {
    var slow =
        OaeReceiver.builder(receiverRegistry(), events -> new CompletableFuture<>())
            .source(new Source("web-main", "secret", Set.of(), Source.UnplannedMode.ALLOW, false))
            .partitionSecret("test-secret")
            .piiSecret("test-pii-secret")
            .sinkTimeout(Duration.ofMillis(10))
            .build();
    assertEquals(
        503,
        slow.handle(
                new ReceiverRequest(
                    "POST",
                    "/v1/identify",
                    Map.of(),
                    "{\"userId\":\"u1\",\"writeKey\":\"secret\"}".getBytes()))
            .toCompletableFuture()
            .join()
            .status());
  }

  private static Registry receiverRegistry() {
    try {
      return Registry.load(Path.of(System.getProperty("oae.repo.root"), "registry"));
    } catch (Exception e) {
      throw new RuntimeException(e);
    }
  }
}
