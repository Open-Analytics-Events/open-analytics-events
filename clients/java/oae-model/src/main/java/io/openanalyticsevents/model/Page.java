package io.openanalyticsevents.model;

import java.util.LinkedHashMap;
import java.util.Map;

/** A page call: that the user saw a page. */
public final class Page extends Call<Page> {
  private String name;
  private String category;

  /**
   * Kept as given, and copied when the call becomes a message: a map that fails to read is
   * reported, not thrown.
   */
  private Map<String, Object> properties;

  /** The page's name. */
  public Page name(String name) {
    this.name = name;
    return this;
  }

  public String name() {
    return name;
  }

  /** The page's category. */
  public Page category(String category) {
    this.category = category;
    return this;
  }

  public String category() {
    return category;
  }

  /** One property; {@code properties} is free to the application. */
  public Page property(String key, Object value) {
    if (value == null && properties == null) return this;
    Map<String, Object> changed = new LinkedHashMap<>(properties());
    if (value == null) changed.remove(key);
    else changed.put(key, value);
    properties = changed;
    return this;
  }

  public Page properties(Map<String, Object> properties) {
    this.properties = properties;
    return this;
  }

  public Map<String, Object> properties() {
    return properties == null ? Map.of() : properties;
  }

  @Override
  public CallType type() {
    return CallType.PAGE;
  }

  @Override
  protected void callFields(Map<String, Object> fields) {
    if (name != null) fields.put("name", name);
    if (category != null) fields.put("category", category);
    if (properties != null) fields.put("properties", properties);
  }

  @Override
  protected Page self() {
    return this;
  }
}
