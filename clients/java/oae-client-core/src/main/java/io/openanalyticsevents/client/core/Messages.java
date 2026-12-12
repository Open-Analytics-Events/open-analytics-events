package io.openanalyticsevents.client.core;

import com.github.f4b6a3.uuid.factory.standard.TimeOrderedEpochFactory;
import io.openanalyticsevents.model.Call;
import io.openanalyticsevents.model.CallType;
import io.openanalyticsevents.model.Rules;
import io.openanalyticsevents.model.Value;
import java.lang.reflect.Array;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Date;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Supplier;

/** Builds the messages of the six calls from the model's calls, with what the library adds. */
public final class Messages {
  public static final String SPEC_VERSION = io.openanalyticsevents.model.Module.SPEC_VERSION;
  private static final DateTimeFormatter INSTANT =
      new DateTimeFormatterBuilder().appendInstant(3).toFormatter();

  public static String instant(Instant value) {
    return INSTANT.format(value);
  }

  private Messages() {}

  public static Supplier<String> uuidV7() {
    TimeOrderedEpochFactory factory = new TimeOrderedEpochFactory(new SecureRandom());
    return () -> factory.create().toString();
  }

  public static Stamp stamp(Clock clock, Supplier<String> ids) {
    return new Stamp(ids.get(), clock.instant(), null, null, Map.of());
  }

  /**
   * The message of a call, with what the library adds. Returns {@code null} when the library must
   * report the call as invalid (B-invalid-call); never throws.
   */
  public static Map<String, Object> build(Call<?> call, Stamp stamp) {
    try {
      CallType type = call.type();
      Map<String, Object> given = copyObject(call.toFields());
      Map<String, Object> message = new LinkedHashMap<>();
      if (stamp.anonymousId() != null) message.put("anonymousId", stamp.anonymousId());
      message.put("timestamp", instant(stamp.timestamp()));
      // A null field is an absent one; it must not hide what the library adds.
      given.forEach((key, value) -> {
        if (value != null) message.put(key, value);
      });
      message.put("type", type.wireName());
      message.put("messageId", stamp.messageId());
      message.put("context", context(given.get("context"), stamp));
      return Rules.isSendable(message) ? message : null;
    } catch (RuntimeException | StackOverflowError e) {
      // A map that cannot be read, a cycle or endless nesting: reported, never thrown.
      return null;
    }
  }

  /** The context to send; a {@code context} that is not an object is returned as it is. */
  @SuppressWarnings("unchecked")
  private static Object context(Object given, Stamp stamp) {
    if (given != null && !(given instanceof Map)) return given;
    Map<String, Object> context = new LinkedHashMap<>();
    if (stamp.context() != null) context.putAll(stamp.context());
    if (stamp.sessionId() != null) context.put("sessionId", stamp.sessionId());
    if (given != null) context.putAll((Map<String, Object>) given);
    context.put("oae", Map.of("specVersion", SPEC_VERSION));
    return context;
  }

  @SuppressWarnings("unchecked")
  private static Map<String, Object> copyObject(Map<String, Object> value) {
    return (Map<String, Object>) copy(value, new IdentityHashMap<>());
  }

  private static Object copy(Object value, IdentityHashMap<Object, Boolean> seen) {
    if (value instanceof Map<?, ?> map) {
      if (seen.put(map, true) != null) throw new IllegalArgumentException("cycle");
      Map<String, Object> result = new LinkedHashMap<>();
      for (Map.Entry<?, ?> entry : map.entrySet()) {
        if (!(entry.getKey() instanceof String key)) throw new IllegalArgumentException("JSON key");
        result.put(key, copy(entry.getValue(), seen));
      }
      seen.remove(map);
      return result;
    }
    if (value instanceof Collection<?> collection) {
      if (seen.put(collection, true) != null) throw new IllegalArgumentException("cycle");
      List<Object> result = new ArrayList<>();
      for (Object item : collection) result.add(copy(item, seen));
      seen.remove(collection);
      return result;
    }
    if (value != null && value.getClass().isArray()) {
      List<Object> result = new ArrayList<>();
      for (int i = 0; i < Array.getLength(value); i++) result.add(copy(Array.get(value, i), seen));
      return result;
    }
    return scalar(value);
  }

  /** Fixes the value of what could change later, and writes times as the binding wants them. */
  private static Object scalar(Object value) {
    if (value instanceof CharSequence text) return text.toString();
    if (value instanceof Value object) return object.value();
    if (value instanceof Instant instant) return instant(instant);
    if (value instanceof OffsetDateTime time) return instant(time.toInstant());
    if (value instanceof ZonedDateTime time) return instant(time.toInstant());
    if (value instanceof Date date) return instant(Instant.ofEpochMilli(date.getTime()));
    if (value instanceof AtomicInteger number) return number.get();
    if (value instanceof AtomicLong number) return number.get();
    if (value instanceof Double number && !Double.isFinite(number)) return null;
    if (value instanceof Float number && !Float.isFinite(number)) return null;
    return value;
  }

  /** Values supplied by the client for one call. */
  public record Stamp(
      String messageId,
      Instant timestamp,
      String anonymousId,
      String sessionId,
      Map<String, Object> context) {}
}
