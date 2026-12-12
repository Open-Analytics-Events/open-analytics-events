package io.openanalyticsevents.client.core;

import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.function.DoubleSupplier;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/** The environment used by a client, replaceable as one object in tests. */
public record Sources(
    LongSupplier clock, Supplier<String> ids, DoubleSupplier random, Scheduler scheduler) {
  private static final ScheduledExecutorService TIMER = timer();

  public static Sources system() {
    return new Sources(
        System::currentTimeMillis, Messages.uuidV7(), Math::random, Sources::schedule);
  }

  private static Cancellation schedule(long delayMs, Runnable task) {
    var future = TIMER.schedule(task, Math.max(0, delayMs), TimeUnit.MILLISECONDS);
    return () -> future.cancel(false);
  }

  private static ScheduledExecutorService timer() {
    ThreadFactory threads =
        runnable -> {
          Thread thread = new Thread(runnable, "oae-client-timer");
          thread.setDaemon(true);
          return thread;
        };
    ScheduledThreadPoolExecutor timer = new ScheduledThreadPoolExecutor(1, threads);
    // The flush timer is set again at every call; cancelled ones must not pile up.
    timer.setRemoveOnCancelPolicy(true);
    return timer;
  }

  @FunctionalInterface
  public interface Scheduler {
    Cancellation schedule(long delayMs, Runnable task);
  }

  @FunctionalInterface
  public interface Cancellation {
    void cancel();
  }
}
