package io.openanalyticsevents.model;

import java.util.LinkedHashMap;
import java.util.Map;

/** A track call: that the user did something named. */
public final class Track extends Call<Track> {
  private EventName event;

  /**
   * Kept as given, and copied when the call becomes a message: a map that fails to read is
   * reported, not thrown.
   */
  private Map<String, Object> properties;

  /** What the user did: required, 1 to 200 characters (M-track-event). */
  public Track event(EventName event) {
    this.event = event;
    return this;
  }

  public Track event(String event) {
    return event(EventName.of(event));
  }

  public EventName event() {
    return event;
  }

  /** One property; {@code properties} is free to the application. */
  public Track property(String key, Object value) {
    if (value == null && properties == null) return this;
    Map<String, Object> changed = new LinkedHashMap<>(properties());
    if (value == null) changed.remove(key);
    else changed.put(key, value);
    properties = changed;
    return this;
  }

  public Track properties(Map<String, Object> properties) {
    this.properties = properties;
    return this;
  }

  public Map<String, Object> properties() {
    return properties == null ? Map.of() : properties;
  }

  @Override
  public CallType type() {
    return CallType.TRACK;
  }

  @Override
  protected void callFields(Map<String, Object> fields) {
    if (event != null) fields.put("event", event.value());
    if (properties != null) fields.put("properties", properties);
  }

  @Override
  protected Track self() {
    return this;
  }
}
