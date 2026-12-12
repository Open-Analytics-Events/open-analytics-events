package io.openanalyticsevents.client.core;

import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletionStage;

/** A binding that owns message encoding and sending. */
public interface Transport<P> {
  int sizeOf(Map<String, Object> message);

  Encoded<P> encode(List<Map<String, Object>> messages);

  CompletionStage<SendResult> send(P payload);

  record Encoded<P>(P payload, int bytes) {}
}
