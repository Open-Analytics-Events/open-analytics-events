package io.openanalyticsevents.client;

import io.openanalyticsevents.client.core.Client;
import io.openanalyticsevents.client.core.ClientOptions;
import io.openanalyticsevents.client.core.HttpJsonTransport;
import io.openanalyticsevents.client.core.HttpRequest;
import io.openanalyticsevents.client.core.HttpResponse;
import io.openanalyticsevents.client.core.Report;
import io.openanalyticsevents.client.core.Sources;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.function.Consumer;

/** Test-scoped implementation of spec/tck/README.md's adapter contract. */
final class TckAdapter {
  private TckAdapter() {}

  static Client createClient(
      Map<String, Object> config,
      Sources sources,
      TckTransport transport,
      Consumer<Report> onReport) {
    String writeKey = (String) config.getOrDefault("writeKey", "tck_write_key");
    HttpJsonTransport http =
        new HttpJsonTransport(
            new JacksonJsonCodec(),
            request ->
                transport
                    .send(request)
                    .thenCompose(answer -> {
                      if (answer.containsKey("error")) {
                        return CompletableFuture.failedFuture(
                            new RuntimeException(String.valueOf(answer.get("error"))));
                      }
                      return CompletableFuture.completedFuture(
                          new HttpResponse(
                              ((Number) answer.get("status")).intValue(),
                              stringMap(answer.get("headers")),
                              answer.get("body") instanceof String text
                                  ? text
                                  : answer.get("body") == null
                                      ? null
                                      : new JacksonJsonCodec().toJson(answer.get("body"))));
                    }),
            writeKey,
            "body".equals(config.get("auth"))
                ? HttpJsonTransport.Auth.BODY
                : HttpJsonTransport.Auth.BASIC,
            (String) config.getOrDefault("contentType", "application/json"));
    ClientOptions options = new ClientOptions(http);
    apply(options, config);
    return new Client(
        options
            .sources(sources)
            .anonymousId((String) config.get("anonymousId"))
            .sessionId(() -> (String) config.get("sessionId"))
            .onReport(onReport));
  }

  private static void apply(ClientOptions options, Map<String, Object> config) {
    if (config.get("maxBatchSize") instanceof Number n) options.maxBatchSize(n.intValue());
    if (config.get("flushIntervalMs") instanceof Number n) options.flushIntervalMs(n.longValue());
    if (config.get("maxQueueSize") instanceof Number n) options.maxQueueSize(n.intValue());
    if (config.get("maxMessageBytes") instanceof Number n) options.maxMessageBytes(n.intValue());
    if (config.get("maxRequestBytes") instanceof Number n) options.maxRequestBytes(n.intValue());
    if (config.get("maxRetries") instanceof Number n) options.maxRetries(n.intValue());
    if (config.get("retryBaseDelayMs") instanceof Number n) options.retryBaseDelayMs(n.longValue());
    if (config.get("retryMaxDelayMs") instanceof Number n) options.retryMaxDelayMs(n.longValue());
    if (config.get("closeTimeoutMs") instanceof Number n) options.closeTimeoutMs(n.longValue());
  }

  private static Map<String, String> stringMap(Object value) {
    if (value == null) return Map.of();
    Map<String, String> result = new java.util.HashMap<>();
    ((Map<String, Object>) value).forEach((key, item) -> result.put(key, (String) item));
    return result;
  }

  @FunctionalInterface
  interface TckTransport {
    CompletionStage<Map<String, Object>> send(HttpRequest request);
  }
}
