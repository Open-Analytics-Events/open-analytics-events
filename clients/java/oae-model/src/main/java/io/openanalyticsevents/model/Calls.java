package io.openanalyticsevents.model;

import java.time.Instant;
import java.util.Map;

/** The calls, built from the fields of a message: the reverse of {@link Call#toFields()}. */
public final class Calls {

  private Calls() {}

  /** An empty call of the given type. */
  public static Call<?> empty(CallType type) {
    return switch (type) {
      case IDENTIFY -> new Identify();
      case TRACK -> new Track();
      case PAGE -> new Page();
      case SCREEN -> new Screen();
      case GROUP -> new Group();
      case ALIAS -> new Alias();
    };
  }

  /**
   * A call of the given type with the given fields. The fields the call names are set through its
   * setters when their value has the type the setter takes; every other field, and a value of
   * another type, is kept as it is. Nothing is checked and nothing throws: a library reports a bad
   * call {@code invalid}.
   */
  public static Call<?> of(CallType type, Map<String, Object> fields) {
    Call<?> call = empty(type);
    if (fields == null) return call;
    for (Map.Entry<String, Object> entry : fields.entrySet()) {
      if (!set(call, entry.getKey(), entry.getValue())) call.put(entry.getKey(), entry.getValue());
    }
    return call;
  }

  @SuppressWarnings({"rawtypes", "unchecked"})
  private static Call raw(Call<?> call) {
    return call;
  }

  /** Sets a field through its setter when the value fits it; whether the field was taken. */
  @SuppressWarnings("unchecked")
  private static boolean set(Call<?> call, String field, Object value) {
    if (value == null) return true; // a null field is an absent one
    switch (field) {
      case "userId" -> {
        if (!(value instanceof String text)) return false;
        raw(call).userId(text);
      }
      case "anonymousId" -> {
        if (!(value instanceof String text)) return false;
        raw(call).anonymousId(text);
      }
      case "timestamp" -> {
        if (!(value instanceof Instant instant)) return false;
        raw(call).timestamp(instant);
      }
      case "context" -> {
        if (!(value instanceof Map<?, ?> map)) return false;
        raw(call).context(Context.of((Map<String, Object>) map));
      }
      case "integrations" -> {
        if (!(value instanceof Map<?, ?> map)) return false;
        raw(call).integrations((Map<String, Object>) map);
      }
      case "event" -> {
        if (!(call instanceof Track track && value instanceof String text)) return false;
        track.event(text);
      }
      case "groupId" -> {
        if (!(call instanceof Group group && value instanceof String text)) return false;
        group.groupId(text);
      }
      case "previousId" -> {
        if (!(call instanceof Alias alias && value instanceof String text)) return false;
        alias.previousId(text);
      }
      case "name" -> {
        if (!(value instanceof String text)) return false;
        if (call instanceof Page page) page.name(text);
        else if (call instanceof Screen screen) screen.name(text);
        else return false;
      }
      case "category" -> {
        if (!(value instanceof String text)) return false;
        if (call instanceof Page page) page.category(text);
        else if (call instanceof Screen screen) screen.category(text);
        else return false;
      }
      case "properties" -> {
        if (!(value instanceof Map<?, ?> map)) return false;
        Map<String, Object> properties = (Map<String, Object>) map;
        if (call instanceof Track track) track.properties(properties);
        else if (call instanceof Page page) page.properties(properties);
        else if (call instanceof Screen screen) screen.properties(properties);
        else return false;
      }
      case "traits" -> {
        if (!(value instanceof Map<?, ?> map)) return false;
        Map<String, Object> traits = (Map<String, Object>) map;
        if (call instanceof Identify identify) identify.traits(traits);
        else if (call instanceof Group group) group.traits(traits);
        else return false;
      }
      default -> {
        return false;
      }
    }
    return true;
  }
}
