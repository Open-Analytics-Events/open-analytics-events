package io.openanalyticsevents.model;

/** What the user did: 1 to 200 characters, counted as Unicode code points (M-track-event). */
public record EventName(String value) implements Value {

  /** The most characters a name may have. */
  public static final int MAX_LENGTH = 200;

  /** The value object, or {@code null} for no value: an absent field. */
  public static EventName of(String value) {
    return value == null ? null : new EventName(value);
  }

  /** The length in Unicode code points, as the rule counts. */
  public int length() {
    return value == null ? 0 : value.codePointCount(0, value.length());
  }

  @Override
  public String toString() {
    return String.valueOf(value);
  }
}
