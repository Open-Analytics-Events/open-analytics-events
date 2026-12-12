package io.openanalyticsevents.client.core;

import java.nio.charset.StandardCharsets;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletionStage;

/** The OAE HTTP/JSON binding, with an injectable HTTP implementation. */
public final class HttpJsonTransport implements Transport<HttpRequest> {
  public enum Auth {
    BASIC,
    BODY
  }

  private final JsonCodec codec;
  private final HttpSend http;
  private final String writeKey;
  private final Auth auth;
  private final String contentType;

  public HttpJsonTransport(JsonCodec codec, HttpSend http, String writeKey) {
    this(codec, http, writeKey, Auth.BASIC, "application/json");
  }

  public HttpJsonTransport(
      JsonCodec codec, HttpSend http, String writeKey, Auth auth, String contentType) {
    this.codec = codec;
    this.http = http;
    this.writeKey = writeKey;
    this.auth = auth;
    this.contentType = contentType;
  }

  @Override
  public int sizeOf(Map<String, Object> message) {
    return codec.toJson(message).getBytes(StandardCharsets.UTF_8).length;
  }

  @Override
  public Encoded<HttpRequest> encode(List<Map<String, Object>> messages) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("batch", messages);
    if (auth == Auth.BODY) body.put("writeKey", writeKey);
    String encoded = codec.toJson(body);
    Map<String, String> headers = new LinkedHashMap<>();
    headers.put("Content-Type", contentType);
    if (auth == Auth.BASIC) {
      String credential =
          Base64.getEncoder().encodeToString((writeKey + ":").getBytes(StandardCharsets.UTF_8));
      headers.put("Authorization", "Basic " + credential);
    }
    return new Encoded<>(
        new HttpRequest("POST", "/v1/batch", headers, encoded),
        encoded.getBytes(StandardCharsets.UTF_8).length);
  }

  @Override
  public CompletionStage<SendResult> send(HttpRequest payload) {
    return http.send(payload).thenApply(this::outcome);
  }

  private SendResult outcome(HttpResponse response) {
    String detail = "HTTP " + response.status();
    int status = response.status();
    if (status >= 200 && status < 300) {
      return SendResult.accepted(rejectedIndexes(response.body()), detail);
    }
    if (status == 408 || status == 429 || status >= 500) {
      Long afterMs = null;
      Long atMs = null;
      if (status == 408 || status == 429 || status == 503) {
        String header = header(response.headers(), "retry-after");
        if (header != null && header.trim().matches("[0-9]{1,12}")) {
          afterMs = Long.parseLong(header.trim()) * 1000;
        } else if (header != null) {
          try {
            atMs =
                ZonedDateTime.parse(header.trim(), DateTimeFormatter.RFC_1123_DATE_TIME)
                    .toInstant()
                    .toEpochMilli();
          } catch (RuntimeException ignored) {
            // Invalid Retry-After values use normal backoff.
          }
        }
      }
      return SendResult.retry(detail, afterMs, atMs);
    }
    return SendResult.refused(status == 400 || status == 422 ? "rejected" : "failed", detail);
  }

  @SuppressWarnings("unchecked")
  private Set<Integer> rejectedIndexes(String body) {
    Set<Integer> result = new HashSet<>();
    try {
      Object decoded = codec.fromJson(body == null ? "" : body);
      if (!(decoded instanceof Map)) return result;
      Object rejected = ((Map<String, Object>) decoded).get("rejected");
      if (!(rejected instanceof List)) return result;
      for (Object entry : (List<Object>) rejected) {
        if (entry instanceof Map
            && ((Map<String, Object>) entry).get("index") instanceof Number index) {
          result.add(index.intValue());
        }
      }
    } catch (RuntimeException ignored) {
      // A successful answer without a readable rejection list accepts every item.
    }
    return result;
  }

  private static String header(Map<String, String> headers, String name) {
    if (headers == null) return null;
    for (Map.Entry<String, String> entry : headers.entrySet()) {
      if (entry.getKey().equalsIgnoreCase(name)) return entry.getValue();
    }
    return null;
  }
}
