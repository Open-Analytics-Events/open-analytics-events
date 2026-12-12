package io.openanalyticsevents.io;

import java.util.Map;

public record OaeEvent(
    String id,
    String source,
    String type,
    String time,
    String dataSchema,
    String partitionKey,
    String eventName,
    String sessionId,
    String traceParent,
    String traceState,
    String data,
    Map<String, String> extensions) {
  public OaeEvent {
    extensions = Map.copyOf(extensions);
  }

  public String specVersion() {
    return "1.0";
  }

  public String dataContentType() {
    return "application/json";
  }
}
