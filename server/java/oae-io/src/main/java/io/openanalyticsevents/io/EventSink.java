package io.openanalyticsevents.io;

import java.util.List;
import java.util.concurrent.CompletionStage;

/**
 * Stores the events of one request. A failed stage makes the receiver answer 503 and the client
 * send the request again, so an implementation must tolerate an event whose {@code id} and {@code
 * source} it has already stored.
 */
@FunctionalInterface
public interface EventSink {
  CompletionStage<Void> accept(List<OaeEvent> events);
}
