package io.openanalyticsevents.model.traits;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * The traits of a group call: the standard ones typed here, each of the organizational privacy
 * class, and the application's own through {@link #put}. Nothing here throws.
 */
public final class GroupTraits {
  private Map<String, Object> fields = new LinkedHashMap<>();
  // False while `fields` is the application's map: it is copied before the first change.
  private boolean owned = true;

  public static GroupTraits of() {
    return new GroupTraits();
  }

  /**
   * The traits over a JSON object of them; the standard setters and getters read and write its
   * copy.
   */
  public static GroupTraits ofMap(Map<String, Object> fields) {
    GroupTraits traits = new GroupTraits();
    if (fields != null) {
      traits.fields = fields;
      traits.owned = false;
    }
    return traits;
  }

  /** The traits as a JSON object: a copy. */
  public Map<String, Object> toMap() {
    return new LinkedHashMap<>(fields);
  }

  /** A trait the model does not name, or a standard one with a value of another type. */
  public GroupTraits put(String trait, Object value) {
    if (!owned) {
      fields = new LinkedHashMap<>(fields);
      owned = true;
    }
    if (value == null) fields.remove(trait);
    else fields.put(trait, value);
    return this;
  }

  public Object get(String trait) {
    return fields.get(trait);
  }

  /** Where the group is located or receives mail. */
  public GroupTraits address(Address address) {
    return put("address", address == null ? null : address.toMap());
  }

  public Address address() {
    return Traits.address(fields.get("address"));
  }

  /** Address of a picture of the group. */
  public GroupTraits avatar(String avatar) {
    return put("avatar", avatar);
  }

  public String avatar() {
    return fields.get("avatar") instanceof String text ? text : null;
  }

  /** When the group was created, as an RFC 3339 instant. */
  public GroupTraits createdAt(String createdAt) {
    return put("createdAt", createdAt);
  }

  public String createdAt() {
    return fields.get("createdAt") instanceof String text ? text : null;
  }

  /** A free-text description of the group. */
  public GroupTraits description(String description) {
    return put("description", description);
  }

  public String description() {
    return fields.get("description") instanceof String text ? text : null;
  }

  /** The group's email address. */
  public GroupTraits email(String email) {
    return put("email", email);
  }

  public String email() {
    return fields.get("email") instanceof String text ? text : null;
  }

  /** The group's number of employees. */
  public GroupTraits employees(int employees) {
    return put("employees", employees);
  }

  public Integer employees() {
    return fields.get("employees") instanceof Number n ? n.intValue() : null;
  }

  /** The group's id in the application; the same value as {@code groupId}. */
  public GroupTraits id(String id) {
    return put("id", id);
  }

  public String id() {
    return fields.get("id") instanceof String text ? text : null;
  }

  /** The industry the group is part of. */
  public GroupTraits industry(String industry) {
    return put("industry", industry);
  }

  public String industry() {
    return fields.get("industry") instanceof String text ? text : null;
  }

  /** The group's name. */
  public GroupTraits name(String name) {
    return put("name", name);
  }

  public String name() {
    return fields.get("name") instanceof String text ? text : null;
  }

  /** The group's phone number. */
  public GroupTraits phone(String phone) {
    return put("phone", phone);
  }

  public String phone() {
    return fields.get("phone") instanceof String text ? text : null;
  }

  /** The plan the group is subscribed to. */
  public GroupTraits plan(String plan) {
    return put("plan", plan);
  }

  public String plan() {
    return fields.get("plan") instanceof String text ? text : null;
  }

  /** The group's address on the web. */
  public GroupTraits website(String website) {
    return put("website", website);
  }

  public String website() {
    return fields.get("website") instanceof String text ? text : null;
  }
}
