package io.openanalyticsevents.model.traits;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * The traits of an identify call: the standard ones typed here, each with its privacy class in
 * spec/traits.md, and the application's own through {@link #put}. The receiver accepts any value,
 * and a library does not check them: nothing here throws.
 */
public final class UserTraits {
  private Map<String, Object> fields = new LinkedHashMap<>();
  // False while `fields` is the application's map: it is copied before the first change.
  private boolean owned = true;

  public static UserTraits of() {
    return new UserTraits();
  }

  /**
   * The traits over a JSON object of them; the standard setters and getters read and write its
   * copy.
   */
  public static UserTraits ofMap(Map<String, Object> fields) {
    UserTraits traits = new UserTraits();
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
  public UserTraits put(String trait, Object value) {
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

  /** identifier: where the person lives or receives mail. */
  public UserTraits address(Address address) {
    return put("address", address == null ? null : address.toMap());
  }

  public Address address() {
    return Traits.address(fields.get("address"));
  }

  /** personal: the person's age in years. */
  public UserTraits age(int age) {
    return put("age", age);
  }

  public Integer age() {
    return fields.get("age") instanceof Number n ? n.intValue() : null;
  }

  /** personal: address of a picture of the person. */
  public UserTraits avatar(String avatar) {
    return put("avatar", avatar);
  }

  public String avatar() {
    return fields.get("avatar") instanceof String text ? text : null;
  }

  /** personal: the person's date of birth, as {@code 1994-01-24}. */
  public UserTraits birthday(String birthday) {
    return put("birthday", birthday);
  }

  public String birthday() {
    return fields.get("birthday") instanceof String text ? text : null;
  }

  /** personal: the company the person works for. */
  public UserTraits company(Organization company) {
    return put("company", company == null ? null : company.toMap());
  }

  public Organization company() {
    return Traits.organization(fields.get("company"));
  }

  /** personal: when the person's account was created, as an RFC 3339 instant. */
  public UserTraits createdAt(String createdAt) {
    return put("createdAt", createdAt);
  }

  public String createdAt() {
    return fields.get("createdAt") instanceof String text ? text : null;
  }

  /** personal: a free-text description the person gives about themselves. */
  public UserTraits description(String description) {
    return put("description", description);
  }

  public String description() {
    return fields.get("description") instanceof String text ? text : null;
  }

  /** identifier: the person's email address. */
  public UserTraits email(String email) {
    return put("email", email);
  }

  public String email() {
    return fields.get("email") instanceof String text ? text : null;
  }

  /** identifier: the person's given name. */
  public UserTraits firstName(String firstName) {
    return put("firstName", firstName);
  }

  public String firstName() {
    return fields.get("firstName") instanceof String text ? text : null;
  }

  /** personal: the person's gender, as the application records it. */
  public UserTraits gender(String gender) {
    return put("gender", gender);
  }

  public String gender() {
    return fields.get("gender") instanceof String text ? text : null;
  }

  /** identifier: the person's id in the application; the same value as {@code userId}. */
  public UserTraits id(String id) {
    return put("id", id);
  }

  public String id() {
    return fields.get("id") instanceof String text ? text : null;
  }

  /** identifier: the person's family name. */
  public UserTraits lastName(String lastName) {
    return put("lastName", lastName);
  }

  public String lastName() {
    return fields.get("lastName") instanceof String text ? text : null;
  }

  /** identifier: the person's full name. */
  public UserTraits name(String name) {
    return put("name", name);
  }

  public String name() {
    return fields.get("name") instanceof String text ? text : null;
  }

  /** identifier: the person's phone number. */
  public UserTraits phone(String phone) {
    return put("phone", phone);
  }

  public String phone() {
    return fields.get("phone") instanceof String text ? text : null;
  }

  /** personal: the person's position, usually at a company. */
  public UserTraits title(String title) {
    return put("title", title);
  }

  public String title() {
    return fields.get("title") instanceof String text ? text : null;
  }

  /** identifier: the person's handle, unique in the application. */
  public UserTraits username(String username) {
    return put("username", username);
  }

  public String username() {
    return fields.get("username") instanceof String text ? text : null;
  }

  /** identifier: the person's own address on the web. */
  public UserTraits website(String website) {
    return put("website", website);
  }

  public String website() {
    return fields.get("website") instanceof String text ? text : null;
  }
}
