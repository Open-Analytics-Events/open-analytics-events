package io.openanalyticsevents.model;

/**
 * The user's id in the application: non-empty when present (M-identity-ids).
 *
 * <p>A value object holds whatever it is given and never throws: a bad value is data, reported
 * {@code invalid} by a library, because a typed call does not throw (B-invalid-call).
 */
public record UserId(String value) implements Value {

  /** The value object, or {@code null} for no value: an absent field. */
  public static UserId of(String value) {
    return value == null ? null : new UserId(value);
  }

  @Override
  public String toString() {
    return String.valueOf(value);
  }
}
