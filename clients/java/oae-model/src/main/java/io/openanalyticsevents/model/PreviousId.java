package io.openanalyticsevents.model;

/** The earlier identity of an alias call: non-empty (M-alias-previous-id). */
public record PreviousId(String value) implements Value {

  /** The value object, or {@code null} for no value: an absent field. */
  public static PreviousId of(String value) {
    return value == null ? null : new PreviousId(value);
  }

  @Override
  public String toString() {
    return String.valueOf(value);
  }
}
