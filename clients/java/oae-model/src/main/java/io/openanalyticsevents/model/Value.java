package io.openanalyticsevents.model;

/**
 * A value object of the model that is a string with a rule: its {@link #value()} may even be empty
 * or null.
 */
public interface Value {

  String value();
}
