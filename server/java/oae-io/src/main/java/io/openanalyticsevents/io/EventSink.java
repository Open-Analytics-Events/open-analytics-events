package io.openanalyticsevents.io;

import java.util.List;
import java.util.concurrent.CompletionStage;

@FunctionalInterface
public interface EventSink {
  CompletionStage<Void> accept(List<OaeEvent> events);
}
