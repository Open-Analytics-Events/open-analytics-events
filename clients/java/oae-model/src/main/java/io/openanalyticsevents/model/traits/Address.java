package io.openanalyticsevents.model.traits;

import java.util.Map;

/** A postal address: the {@code address} trait (spec/traits.md, class identifier). */
public record Address(String city, String country, String postalCode, String state, String street) {

  public static Address of(String city, String country) {
    return new Address(city, country, null, null, null);
  }

  /** As the JSON object of the trait. */
  public Map<String, Object> toMap() {
    return Traits.toMap(
        "city",
        city,
        "country",
        country,
        "postalCode",
        postalCode,
        "state",
        state,
        "street",
        street);
  }
}
