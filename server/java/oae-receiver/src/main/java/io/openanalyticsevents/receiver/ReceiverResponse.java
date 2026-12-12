package io.openanalyticsevents.receiver;

import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

public record ReceiverResponse(int status, Map<String, String> headers, byte[] body) {
  public ReceiverResponse {
    headers = Map.copyOf(headers);
    body = body.clone();
  }

  @Override
  public byte[] body() {
    return body.clone();
  }

  public static ReceiverResponse json(int status, String body) {
    return new ReceiverResponse(
        status,
        Map.of("content-type", "application/json; charset=utf-8"),
        body.getBytes(StandardCharsets.UTF_8));
  }

  public static ReceiverResponse problem(int status, String code) {
    String title =
        switch (status) {
          case 400 -> "Bad Request";
          case 401 -> "Unauthorized";
          case 403 -> "Forbidden";
          case 404 -> "Not Found";
          case 405 -> "Method Not Allowed";
          case 413 -> "Payload Too Large";
          case 415 -> "Unsupported Media Type";
          case 422 -> "Unprocessable Entity";
          case 503 -> "Service Unavailable";
          default -> "Internal Server Error";
        };
    String body =
        "{\"type\":\"about:blank\",\"title\":\""
            + title
            + "\",\"status\":"
            + status
            + ",\"code\":\""
            + code
            + "\"}";
    return new ReceiverResponse(
        status,
        Map.of("content-type", "application/problem+json"),
        body.getBytes(StandardCharsets.UTF_8));
  }

  ReceiverResponse with(Map<String, String> more) {
    Map<String, String> all = new HashMap<>(headers);
    all.putAll(more);
    return new ReceiverResponse(status, all, body);
  }
}
