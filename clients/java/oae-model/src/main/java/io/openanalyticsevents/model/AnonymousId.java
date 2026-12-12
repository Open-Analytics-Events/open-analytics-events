package io.openanalyticsevents.model;

/**
 * An id for a visitor who is not known yet: non-empty when present (M-identity-ids). Never made up
 * by a server-side library (M-library-anonymous-id).
 */
public record AnonymousId(String value) implements Value {

  /** The value object, or {@code null} for no value: an absent field. */
  public static AnonymousId of(String value) {
    return value == null ? null : new AnonymousId(value);
  }

  @Override
  public String toString() {
    return String.valueOf(value);
  }
}
