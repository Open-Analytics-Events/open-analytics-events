package io.openanalyticsevents.model;

/**
 * Identifies a message so a receiver can drop duplicates: non-empty, and kept across retries
 * (M-message-id).
 */
public record MessageId(String value) implements Value {

  /** The value object, or {@code null} for no value: an absent field. */
  public static MessageId of(String value) {
    return value == null ? null : new MessageId(value);
  }

  @Override
  public String toString() {
    return String.valueOf(value);
  }
}
