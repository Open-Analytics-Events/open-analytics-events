package io.openanalyticsevents.client.core;

/** The single outcome reported for a message. */
public record Report(String code, String messageId, String detail) {
  public Report(String code, String messageId) {
    this(code, messageId, null);
  }
}
