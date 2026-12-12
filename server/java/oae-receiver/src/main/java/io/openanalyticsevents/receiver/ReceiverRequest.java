package io.openanalyticsevents.receiver;

import java.util.Map;

public record ReceiverRequest(
    String method, String path, Map<String, String> headers, byte[] body) {
  public ReceiverRequest {
    headers = Map.copyOf(headers);
    body = body.clone();
  }

  @Override
  public byte[] body() {
    return body.clone();
  }

  public String header(String name) {
    for (var entry : headers.entrySet()) {
      if (entry.getKey().equalsIgnoreCase(name)) return entry.getValue();
    }
    return null;
  }
}
