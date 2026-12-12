package io.openanalyticsevents.io;

import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.CopyOnWriteArrayList;

public final class InMemorySink implements EventSink {
  private final List<OaeEvent> events = new CopyOnWriteArrayList<>();

  @Override
  public CompletionStage<Void> accept(List<OaeEvent> accepted) {
    events.addAll(accepted);
    return CompletableFuture.completedFuture(null);
  }

  public List<OaeEvent> events() {
    return List.copyOf(events);
  }

  public void clear() {
    events.clear();
  }
}
