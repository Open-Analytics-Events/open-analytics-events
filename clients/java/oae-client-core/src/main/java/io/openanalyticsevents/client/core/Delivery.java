package io.openanalyticsevents.client.core;

import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;

/** The bounded queue and at most one request in flight. */
final class Delivery {
  private final ClientOptions options;
  private final Transport<Object> transport;
  private final Deque<Item> queue = new ArrayDeque<>();
  private final List<Waiter> waiters = new ArrayList<>();
  private final Queue<Runnable> outbox = new ArrayDeque<>();
  private Flight flight;
  private boolean draining;
  private boolean pumping;
  private boolean pumpAgain;
  private boolean flushing;
  private boolean closing;
  private boolean finished;
  private CompletableFuture<Void> closeResult;
  private Sources.Cancellation cancelFlush;
  private Sources.Cancellation cancelRetry;
  private Sources.Cancellation cancelDeadline;

  @SuppressWarnings("unchecked")
  Delivery(ClientOptions options) {
    this.options = options;
    this.transport = (Transport<Object>) options.transport;
  }

  void add(String messageId, Map<String, Object> message) {
    synchronized (this) {
      accept(messageId, message);
    }
    drain();
  }

  private void accept(String messageId, Map<String, Object> message) {
    if (closing) {
      report("closed", messageId, null);
      return;
    }
    if (message == null) {
      report("invalid", messageId, null);
      return;
    }
    long now = options.sources.clock().getAsLong();
    try {
      Map<String, Object> sent = withSentAt(message, now);
      if (transport.sizeOf(sent) > options.maxMessageBytes
          || transport.encode(List.of(sent)).bytes() > options.maxRequestBytes) {
        report("too_large", messageId, null);
        return;
      }
    } catch (RuntimeException e) {
      report("invalid", messageId, String.valueOf(e));
      return;
    }
    queue.addLast(new Item(message, now));
    if (queue.size() > options.maxQueueSize) {
      report("queue_full", queue.removeFirst().messageId(), null);
    }
    pump();
  }

  CompletionStage<Void> flush() {
    CompletionStage<Void> result;
    synchronized (this) {
      result = startFlush();
    }
    drain();
    return result;
  }

  private CompletionStage<Void> startFlush() {
    List<Item> items = allItems();
    if (items.isEmpty()) return CompletableFuture.completedFuture(null);
    CompletableFuture<Void> result = new CompletableFuture<>();
    Set<String> pending = new HashSet<>();
    for (Item item : items) pending.add(item.messageId());
    waiters.add(new Waiter(pending, result));
    flushing = !queue.isEmpty();
    pump();
    return result;
  }

  CompletionStage<Void> close() {
    CompletionStage<Void> result;
    synchronized (this) {
      result = startClose();
    }
    drain();
    return result;
  }

  private CompletionStage<Void> startClose() {
    if (closeResult != null) return closeResult;
    closing = true;
    closeResult = new CompletableFuture<>();
    cancelDeadline = options.sources.scheduler().schedule(options.closeTimeoutMs, this::abandon);
    pump();
    return closeResult;
  }

  private void pump() {
    if (pumping) {
      pumpAgain = true;
      return;
    }
    pumping = true;
    try {
      do {
        pumpAgain = false;
        pumpOnce();
      } while (pumpAgain);
    } finally {
      pumping = false;
    }
  }

  private void pumpOnce() {
    cancel(cancelFlush);
    cancelFlush = null;
    if (queue.isEmpty()) flushing = false;
    Item oldest = queue.peekFirst();
    if (flight == null && oldest != null) {
      long wait = oldest.queuedAt() + options.flushIntervalMs - options.sources.clock().getAsLong();
      boolean due = closing || flushing || queue.size() >= options.maxBatchSize || wait <= 0;
      if (due) send();
      else cancelFlush = options.sources.scheduler().schedule(wait, this::onTimer);
    }
    if (closing && flight == null && queue.isEmpty()) finish();
  }

  private void onTimer() {
    synchronized (this) {
      pump();
    }
    drain();
  }

  private void send() {
    long now = options.sources.clock().getAsLong();
    int count = Math.min(queue.size(), options.maxBatchSize);
    Transport.Encoded<Object> encoded = null;
    List<Item> items = new ArrayList<>();
    while (count > 0) {
      items = peek(count, now);
      try {
        encoded = transport.encode(messages(items));
        if (encoded.bytes() <= options.maxRequestBytes || count == 1) break;
      } catch (RuntimeException e) {
        for (Item item : items) report("invalid", item.messageId(), String.valueOf(e));
        for (int i = 0; i < count; i++) queue.removeFirst();
        pump();
        return;
      }
      count--;
    }
    if (encoded == null) return;
    for (int i = 0; i < count; i++) queue.removeFirst();
    flushing = flushing && !queue.isEmpty();
    flight = new Flight(items, encoded.payload());
    attempt(flight);
  }

  private void attempt(Flight attempted) {
    CompletionStage<SendResult> sending;
    try {
      sending = transport.send(attempted.payload());
    } catch (RuntimeException | Error e) {
      sending = CompletableFuture.failedFuture(e);
    }
    if (sending == null) sending = CompletableFuture.completedFuture(null);
    sending.whenComplete((result, error) -> {
      synchronized (this) {
        settle(
            attempted,
            error == null && result != null
                ? result
                : SendResult.retry(String.valueOf(error), null, null));
      }
      drain();
    });
  }

  private void settle(Flight settled, SendResult result) {
    if (flight != settled || finished) return;
    settled.attempts++;
    if (result.kind() == SendResult.Kind.RETRY && settled.attempts <= options.maxRetries) {
      long delay = retryDelay(settled, result);
      cancelRetry =
          options
              .sources
              .scheduler()
              .schedule(
                  delay,
                  () -> {
                    synchronized (this) {
                      cancelRetry = null;
                      if (flight == settled && !finished) attempt(settled);
                    }
                    drain();
                  });
      return;
    }
    flight = null;
    int index = 0;
    for (Item item : settled.items()) {
      String code;
      if (result.kind() == SendResult.Kind.RETRY) code = "retries_exhausted";
      else if (result.kind() == SendResult.Kind.REFUSED) code = result.code();
      else code = result.rejected().contains(index) ? "rejected" : "delivered";
      report(code, item.messageId(), result.detail());
      index++;
    }
    pump();
  }

  private long retryDelay(Flight retried, SendResult result) {
    if (result.afterMs() != null) return result.afterMs();
    if (result.atMs() != null) {
      return Math.max(0, result.atMs() - options.sources.clock().getAsLong());
    }
    double ceiling =
        Math.min(
            options.retryMaxDelayMs,
            options.retryBaseDelayMs * Math.pow(2, retried.attempts() - 1));
    return Math.round(options.sources.random().getAsDouble() * ceiling);
  }

  private void abandon() {
    synchronized (this) {
      giveUp();
    }
    drain();
  }

  private void giveUp() {
    if (finished) return;
    List<Item> items = allItems();
    flight = null;
    queue.clear();
    cancel(cancelRetry);
    for (Item item : items) report("closed", item.messageId(), null);
    finish();
  }

  private void finish() {
    if (finished) return;
    finished = true;
    cancel(cancelDeadline);
    cancel(cancelFlush);
    CompletableFuture<Void> closed = closeResult;
    if (closed != null) outbox.add(() -> closed.complete(null));
  }

  private List<Item> allItems() {
    List<Item> items = new ArrayList<>();
    if (flight != null) items.addAll(flight.items());
    items.addAll(queue);
    return items;
  }

  private List<Item> peek(int count, long now) {
    List<Item> result = new ArrayList<>();
    int index = 0;
    for (Item item : queue) {
      if (index++ == count) break;
      result.add(item.withSentAt(now));
    }
    return result;
  }

  private static List<Map<String, Object>> messages(List<Item> items) {
    return items.stream().map(Item::message).toList();
  }

  private static Map<String, Object> withSentAt(Map<String, Object> message, long now) {
    Map<String, Object> sent = new LinkedHashMap<>(message);
    sent.put("sentAt", Messages.instant(Instant.ofEpochMilli(now)));
    return sent;
  }

  private void report(String code, String messageId, String detail) {
    Report report = new Report(code, messageId, detail);
    outbox.add(() -> options.onReport.accept(report));
    for (Iterator<Waiter> each = waiters.iterator(); each.hasNext(); ) {
      Waiter waiter = each.next();
      waiter.pending().remove(messageId);
      if (waiter.pending().isEmpty()) {
        each.remove();
        outbox.add(() -> waiter.result().complete(null));
      }
    }
  }

  /**
   * Calls the application, in order and without the lock. One thread at a time does it; a call made
   * from a callback, or from another thread meanwhile, only adds to the queue of what is to be
   * told.
   */
  private void drain() {
    synchronized (this) {
      if (draining) return;
      draining = true;
    }
    while (true) {
      Runnable next;
      synchronized (this) {
        next = outbox.poll();
        if (next == null) {
          draining = false;
          return;
        }
      }
      try {
        next.run();
      } catch (RuntimeException | Error ignored) {
        // An application callback cannot interrupt delivery.
      }
    }
  }

  private static void cancel(Sources.Cancellation cancellation) {
    if (cancellation != null) cancellation.cancel();
  }

  private record Item(Map<String, Object> message, long queuedAt) {
    String messageId() {
      return (String) message.get("messageId");
    }

    Item withSentAt(long now) {
      return new Item(Delivery.withSentAt(message, now), queuedAt);
    }
  }

  private static final class Flight {
    private final List<Item> items;
    private final Object payload;
    private int attempts;

    private Flight(List<Item> items, Object payload) {
      this.items = items;
      this.payload = payload;
    }

    List<Item> items() {
      return items;
    }

    Object payload() {
      return payload;
    }

    int attempts() {
      return attempts;
    }
  }

  private record Waiter(Set<String> pending, CompletableFuture<Void> result) {}
}
