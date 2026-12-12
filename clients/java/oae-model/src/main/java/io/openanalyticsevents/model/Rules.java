package io.openanalyticsevents.model;

import java.util.List;
import java.util.Map;

/**
 * The checks of the model a library makes itself before queueing a message (B-invalid-call); the
 * receiver judges the rest. Nothing here throws.
 */
public final class Rules {

  private Rules() {}

  /**
   * Whether a message can be sent: it has an identity, its open objects are objects, and the fields
   * its call requires are there and filled. A message that cannot be sent is reported {@code
   * invalid}.
   */
  public static boolean isSendable(Map<String, Object> message) {
    if (message == null) return false;
    if (!hasIdentity(message.get("userId"), message.get("anonymousId"))) return false;
    for (String field : List.of("context", "traits", "properties", "integrations")) {
      Object value = message.get(field);
      if (value != null && !(value instanceof Map)) return false;
    }
    return switch (typeOf(message.get("type"))) {
      case "track" ->
          filled(message.get("event")) && lengthOf(message.get("event")) <= EventName.MAX_LENGTH;
      case "group" -> filled(message.get("groupId"));
      case "alias" -> filled(message.get("userId")) && filled(message.get("previousId"));
      case "identify", "page", "screen" -> true;
      default -> false;
    };
  }

  /** The same checks on a typed call, as the message it would become. */
  public static boolean isSendable(Call<?> call) {
    if (call == null) return false;
    try {
      Map<String, Object> message = call.toFields();
      message.put("type", call.type().wireName());
      return isSendable(message);
    } catch (RuntimeException e) {
      return false; // a map of the application that cannot be read
    }
  }

  private static String text(Object value) {
    if (value instanceof Value object) return object.value();
    return value instanceof String string ? string : null;
  }

  /** M-identity-least-one and M-identity-ids: at least one of the two, each a non-empty string. */
  public static boolean hasIdentity(Object userId, Object anonymousId) {
    if (userId == null && anonymousId == null) return false;
    return (userId == null || filled(userId)) && (anonymousId == null || filled(anonymousId));
  }

  /** A non-empty string or value object. */
  public static boolean filled(Object value) {
    String text = text(value);
    return text != null && !text.isEmpty();
  }

  /** The length in Unicode code points, as M-track-event counts. */
  public static int lengthOf(Object text) {
    String value = text.toString();
    return value.codePointCount(0, value.length());
  }

  private static String typeOf(Object type) {
    return type == null ? "" : type.toString();
  }
}
