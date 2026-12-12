package io.openanalyticsevents.client.core;

import io.openanalyticsevents.model.Alias;
import io.openanalyticsevents.model.Call;
import io.openanalyticsevents.model.Group;
import io.openanalyticsevents.model.Identify;
import io.openanalyticsevents.model.Page;
import io.openanalyticsevents.model.Screen;
import io.openanalyticsevents.model.Track;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.CompletionStage;
import java.util.function.Supplier;

/** The six calls; failures are reported and never thrown to the application. */
public class Client implements AutoCloseable {
  private final ClientOptions options;
  private final Delivery delivery;

  public Client(ClientOptions options) {
    this.options = options;
    this.delivery = new Delivery(options);
  }

  public void identify(Identify call) {
    this.call(call);
  }

  public void track(Track call) {
    this.call(call);
  }

  public void page(Page call) {
    this.call(call);
  }

  public void screen(Screen call) {
    this.call(call);
  }

  public void group(Group call) {
    this.call(call);
  }

  public void alias(Alias call) {
    this.call(call);
  }

  /** Any call, when the application chooses its type at run time. */
  public void call(Call<?> call) {
    String id;
    long now;
    try {
      id = options.sources.ids().get();
      now = options.sources.clock().getAsLong();
    } catch (RuntimeException e) {
      return;
    }
    Map<String, Object> context = new LinkedHashMap<>();
    Map<String, Object> observed = read(options.context);
    if (observed != null) context.putAll(observed);
    String traceparent = read(options.traceparent);
    if (traceparent != null && !traceparent.isEmpty()) context.put("traceparent", traceparent);
    String sessionId = read(options.sessionId);
    Messages.Stamp stamp =
        new Messages.Stamp(
            id,
            Instant.ofEpochMilli(now),
            options.anonymousId,
            sessionId == null || sessionId.isEmpty() ? null : sessionId,
            context);
    delivery.add(id, Messages.build(call, stamp));
  }

  public CompletionStage<Void> flush() {
    return delivery.flush();
  }

  public CompletionStage<Void> closeAsync() {
    return delivery.close();
  }

  @Override
  public void close() {
    closeAsync().toCompletableFuture().join();
  }

  /** A provider written by the application must not make a call throw. */
  private static <T> T read(Supplier<T> provider) {
    try {
      return provider.get();
    } catch (RuntimeException e) {
      return null;
    }
  }
}
