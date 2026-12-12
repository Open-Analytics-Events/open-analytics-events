package io.openanalyticsevents.model;

/**
 * Groups the calls of one visit: opaque and non-empty, never derived from a user identifier
 * (M-session-id).
 */
public record SessionId(String value) implements Value {

  /** The value object, or {@code null} for no value: an absent field. */
  public static SessionId of(String value) {
    return value == null ? null : new SessionId(value);
  }

  @Override
  public String toString() {
    return String.valueOf(value);
  }
}
