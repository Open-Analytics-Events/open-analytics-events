package io.openanalyticsevents.model;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * What the application says: one of the six calls, built with fluent setters. Nothing here throws
 * or checks: a call without a field it needs is data, and a library reports it {@code invalid}
 * (B-invalid-call). Open objects ({@code properties}, {@code integrations}) are maps; {@link
 * Context} and the traits are typed over a map.
 *
 * @param <C> the call itself, so that the setters of the common fields return it
 */
public abstract sealed class Call<C extends Call<C>>
    permits Identify, Track, Page, Screen, Group, Alias {
  private UserId userId;
  private AnonymousId anonymousId;
  private Instant timestamp;
  private Context context;
  private Map<String, Object> integrations;
  private final Map<String, Object> extra = new LinkedHashMap<>();

  /** The name of the call (M-call-type). */
  public abstract CallType type();

  /** Who made the call (M-identity-least-one). */
  public final Identity identity() {
    return new Identity(userId, anonymousId);
  }

  public final UserId userId() {
    return userId;
  }

  public final C userId(UserId id) {
    userId = id;
    return self();
  }

  public final C userId(String id) {
    return userId(UserId.of(id));
  }

  public final AnonymousId anonymousId() {
    return anonymousId;
  }

  public final C anonymousId(AnonymousId id) {
    anonymousId = id;
    return self();
  }

  public final C anonymousId(String id) {
    return anonymousId(AnonymousId.of(id));
  }

  public final C identity(Identity identity) {
    userId = identity == null ? null : identity.userId();
    anonymousId = identity == null ? null : identity.anonymousId();
    return self();
  }

  /** When the application made the call; the library sets it when the application did not. */
  public final C timestamp(Instant timestamp) {
    this.timestamp = timestamp;
    return self();
  }

  public final Instant timestamp() {
    return timestamp;
  }

  public final C context(Context context) {
    this.context = context;
    return self();
  }

  public final Context context() {
    return context;
  }

  /** The application's routing hints, never interpreted (M-integrations). */
  public final C integrations(Map<String, Object> integrations) {
    this.integrations = integrations;
    return self();
  }

  public final Map<String, Object> integrations() {
    return integrations;
  }

  /** A field the model does not name: sent as it is. */
  public final C put(String field, Object value) {
    if (value == null) extra.remove(field);
    else extra.put(field, value);
    return self();
  }

  /**
   * The call as the fields of its message, before the library adds anything. A {@code null} field
   * is an absent one. The maps are the application's own: a library copies them when the call is
   * made.
   */
  public final Map<String, Object> toFields() {
    Map<String, Object> fields = new LinkedHashMap<>();
    if (userId != null) fields.put("userId", userId.value());
    if (anonymousId != null) fields.put("anonymousId", anonymousId.value());
    if (timestamp != null) fields.put("timestamp", timestamp);
    if (context != null) fields.put("context", context.toMap());
    if (integrations != null) fields.put("integrations", integrations);
    fields.putAll(extra);
    callFields(fields);
    return fields;
  }

  /** The fields of this call alone, when they are set. */
  protected abstract void callFields(Map<String, Object> fields);

  protected abstract C self();

  @Override
  public final String toString() {
    // No values: they can be personal data or the write key, and logs are no place for them.
    return type().wireName() + " call";
  }
}
