package io.openanalyticsevents.client;

import io.openanalyticsevents.client.core.HttpResponse;
import io.openanalyticsevents.client.core.HttpSend;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.TimeUnit;

/** JDK HTTP sender; redirects are disabled so credentials stay on the configured origin. */
public final class JdkHttpSend implements HttpSend {
  private final HttpClient client;
  private final String base;
  private final Duration timeout;

  public JdkHttpSend(URI base, long requestTimeoutMs) {
    this(
        HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).build(),
        base,
        Duration.ofMillis(requestTimeoutMs));
  }

  public JdkHttpSend(HttpClient client, URI base, Duration timeout) {
    String scheme = base.getScheme();
    if (base.getHost() == null
        || !("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))) {
      throw new IllegalArgumentException("The receiver address must be an http or https URL");
    }
    this.client = client;
    // The request path is appended, so a receiver behind a path prefix keeps it.
    this.base = base.toString().replaceAll("/+$", "");
    this.timeout = timeout;
  }

  @Override
  public CompletionStage<HttpResponse> send(
      io.openanalyticsevents.client.core.HttpRequest request) {
    HttpRequest.Builder builder =
        HttpRequest.newBuilder(URI.create(base + request.path()))
            .timeout(timeout)
            .method(
                request.method(),
                HttpRequest.BodyPublishers.ofString(request.body(), StandardCharsets.UTF_8));
    request.headers().forEach(builder::header);
    return client
        .sendAsync(
            builder.build(),
            java.net.http.HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8))
        // The request's own timeout ends when the answer starts; this one also covers its body.
        .orTimeout(timeout.toMillis() + 1_000, TimeUnit.MILLISECONDS)
        .thenApply(response -> {
          Map<String, String> headers = new LinkedHashMap<>();
          response
              .headers()
              .map()
              .forEach((name, values) -> headers.put(name, String.join(",", values)));
          return new HttpResponse(response.statusCode(), headers, response.body());
        });
  }
}
