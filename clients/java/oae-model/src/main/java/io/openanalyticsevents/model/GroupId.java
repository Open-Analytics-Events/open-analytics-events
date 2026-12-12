package io.openanalyticsevents.model;

/** The group of a group call: non-empty (M-group-id). */
public record GroupId(String value) implements Value {

  /** The value object, or {@code null} for no value: an absent field. */
  public static GroupId of(String value) {
    return value == null ? null : new GroupId(value);
  }

  @Override
  public String toString() {
    return String.valueOf(value);
  }
}
