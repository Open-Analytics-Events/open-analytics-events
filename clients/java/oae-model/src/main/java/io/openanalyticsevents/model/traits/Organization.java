package io.openanalyticsevents.model.traits;

import java.util.Map;

/**
 * A company or another organization: the {@code company} trait. The privacy class is
 * organizational; it is personal data together with a person.
 */
public record Organization(
    String name, String id, String industry, Integer employeeCount, String plan) {

  public static Organization of(String name) {
    return new Organization(name, null, null, null, null);
  }

  /** As the JSON object of the trait. */
  public Map<String, Object> toMap() {
    return Traits.toMap(
        "name", name, "id", id, "industry", industry, "employeeCount", employeeCount, "plan", plan);
  }
}
