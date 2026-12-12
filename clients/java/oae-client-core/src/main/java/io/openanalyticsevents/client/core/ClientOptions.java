package io.openanalyticsevents.client.core;

import java.util.Map;
import java.util.Objects;
import java.util.function.Consumer;
import java.util.function.Supplier;

/** Configuration shared by the core and the default Java client. */
public final class ClientOptions {
  final Transport<?> transport;
  Sources sources = Sources.system();
  int maxBatchSize = 20;
  long flushIntervalMs = 5_000;
  int maxQueueSize = 1_000;
  int maxMessageBytes = 32_768;
  int maxRequestBytes = 512_000;
  int maxRetries = 5;
  long retryBaseDelayMs = 1_000;
  long retryMaxDelayMs = 30_000;
  long closeTimeoutMs = 10_000;
  Consumer<Report> onReport = report -> {};
  String anonymousId;
  Supplier<String> sessionId = () -> null;
  Supplier<String> traceparent = () -> null;
  Supplier<Map<String, Object>> context = Map::of;

  public ClientOptions(Transport<?> transport) {
    this.transport = transport;
  }

  public Supplier<Map<String, Object>> context() {
    return context;
  }

  public ClientOptions sources(Sources value) {
    sources = value;
    return this;
  }

  public ClientOptions maxBatchSize(int value) {
    atLeast(1, value, "maxBatchSize");
    maxBatchSize = value;
    return this;
  }

  public ClientOptions flushIntervalMs(long value) {
    atLeast(0, value, "flushIntervalMs");
    flushIntervalMs = value;
    return this;
  }

  public ClientOptions maxQueueSize(int value) {
    atLeast(1, value, "maxQueueSize");
    maxQueueSize = value;
    return this;
  }

  public ClientOptions maxMessageBytes(int value) {
    atLeast(1, value, "maxMessageBytes");
    maxMessageBytes = value;
    return this;
  }

  public ClientOptions maxRequestBytes(int value) {
    atLeast(1, value, "maxRequestBytes");
    maxRequestBytes = value;
    return this;
  }

  public ClientOptions maxRetries(int value) {
    atLeast(0, value, "maxRetries");
    maxRetries = value;
    return this;
  }

  public ClientOptions retryBaseDelayMs(long value) {
    atLeast(0, value, "retryBaseDelayMs");
    retryBaseDelayMs = value;
    return this;
  }

  public ClientOptions retryMaxDelayMs(long value) {
    atLeast(0, value, "retryMaxDelayMs");
    retryMaxDelayMs = value;
    return this;
  }

  public ClientOptions closeTimeoutMs(long value) {
    atLeast(0, value, "closeTimeoutMs");
    closeTimeoutMs = value;
    return this;
  }

  public ClientOptions onReport(Consumer<Report> value) {
    onReport = value;
    return this;
  }

  public ClientOptions anonymousId(String value) {
    anonymousId = value;
    return this;
  }

  /** The session of a call, read on the calling thread at each call. */
  public ClientOptions sessionId(Supplier<String> value) {
    sessionId = Objects.requireNonNull(value, "sessionId");
    return this;
  }

  /** The W3C trace context of a call, read on the calling thread at each call. */
  public ClientOptions traceparent(Supplier<String> value) {
    traceparent = Objects.requireNonNull(value, "traceparent");
    return this;
  }

  public ClientOptions context(Supplier<Map<String, Object>> value) {
    context = value;
    return this;
  }

  private static void atLeast(long minimum, long value, String option) {
    if (value < minimum) {
      throw new IllegalArgumentException(option + " must be at least " + minimum + ": " + value);
    }
  }
}
