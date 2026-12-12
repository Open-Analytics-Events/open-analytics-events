package io.openanalyticsevents.model.traits;

import java.util.LinkedHashMap;
import java.util.Map;

/** How the nested traits become JSON objects and come back; nothing here throws. */
final class Traits {

  private Traits() {}

  static Map<String, Object> toMap(Object... pairs) {
    Map<String, Object> map = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2)
      if (pairs[i + 1] != null) map.put((String) pairs[i], pairs[i + 1]);
    return map;
  }

  static Address address(Object value) {
    if (!(value instanceof Map<?, ?> map)) return null;
    return new Address(
        string(map.get("city")),
        string(map.get("country")),
        string(map.get("postalCode")),
        string(map.get("state")),
        string(map.get("street")));
  }

  static Organization organization(Object value) {
    if (!(value instanceof Map<?, ?> map)) return null;
    Object employees = map.get("employeeCount");
    return new Organization(
        string(map.get("name")),
        map.get("id") == null ? null : map.get("id").toString(),
        string(map.get("industry")),
        employees instanceof Number n ? n.intValue() : null,
        string(map.get("plan")));
  }

  private static String string(Object value) {
    return value == null ? null : value.toString();
  }
}
