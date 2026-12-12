package io.openanalyticsevents.model;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * The circumstances of a call. OAE defines some keys, each with a setter and a getter here; every
 * other key passes through untouched (M-context-open), which is what {@link #put} and {@link
 * #toMap} keep.
 */
public final class Context {
  public static final String SESSION_ID = "sessionId";
  public static final String TRACEPARENT = "traceparent";
  public static final String TRACESTATE = "tracestate";
  public static final String CONSENT = "consent";
  public static final String IP = "ip";
  public static final String OAE = "oae";

  private Map<String, Object> fields = new LinkedHashMap<>();
  // False while `fields` is the application's map: it is copied before the first change.
  private boolean owned = true;

  public Context() {}

  /**
   * The context over the given fields, which it keeps as they are; copied when the call becomes a
   * message.
   */
  public static Context of(Map<String, Object> fields) {
    Context context = new Context();
    if (fields != null) {
      context.fields = fields;
      context.owned = false;
    }
    return context;
  }

  /** Groups the calls of one visit: opaque, never derived from a user identifier (M-session-id). */
  public Context sessionId(SessionId id) {
    return set(SESSION_ID, id);
  }

  public Context sessionId(String id) {
    return sessionId(SessionId.of(id));
  }

  public SessionId sessionId() {
    Object value = fields.get(SESSION_ID);
    return value == null ? null : SessionId.of(value.toString());
  }

  /**
   * W3C Trace Context, the fallback of a sender that cannot attach it to the request
   * (M-trace-context).
   */
  public Context traceparent(String traceparent) {
    return set(TRACEPARENT, traceparent);
  }

  public String traceparent() {
    return fields.get(TRACEPARENT) instanceof String text ? text : null;
  }

  public Context tracestate(String tracestate) {
    return set(TRACESTATE, tracestate);
  }

  public String tracestate() {
    return fields.get(TRACESTATE) instanceof String text ? text : null;
  }

  /**
   * Category name to {@code true} or {@code false}; the vocabulary is the application's
   * (M-consent).
   */
  public Context consent(Map<String, Boolean> consent) {
    own();
    if (consent == null) fields.remove(CONSENT);
    else fields.put(CONSENT, consent);
    return this;
  }

  /** Consents to one category. */
  public Context consent(String category, boolean allowed) {
    Map<String, Boolean> consent =
        consent() == null ? new LinkedHashMap<>() : new LinkedHashMap<>(consent());
    consent.put(category, allowed);
    own();
    fields.put(CONSENT, consent);
    return this;
  }

  @SuppressWarnings("unchecked")
  public Map<String, Boolean> consent() {
    return fields.get(CONSENT) instanceof Map<?, ?> map ? (Map<String, Boolean>) map : null;
  }

  /** The caller's IP address: server-side libraries only, personal data (M-context-ip). */
  public Context ip(String ip) {
    return set(IP, ip);
  }

  public String ip() {
    return fields.get(IP) instanceof String text ? text : null;
  }

  /** Keys OAE reserves (M-oae-context). */
  public Context oae(OaeContext oae) {
    if (oae == null) return set(OAE, null);
    return set(
        OAE, oae.specVersion() == null ? Map.of() : Map.of("specVersion", oae.specVersion()));
  }

  public OaeContext oae() {
    Object value = fields.get(OAE);
    if (!(value instanceof Map<?, ?> map)) return null;
    Object version = map.get("specVersion");
    return new OaeContext(version == null ? null : version.toString());
  }

  /** A key OAE does not name: sent as it is. A value that is {@code null} removes the key. */
  public Context put(String key, Object value) {
    return set(key, value);
  }

  public Object get(String key) {
    return fields.get(key);
  }

  /** A field of the context, as a JSON object: a copy, later changes do not reach it. */
  public Map<String, Object> toMap() {
    Map<String, Object> copy = new LinkedHashMap<>(fields);
    // A consent given as a map of another type is copied key by key when it is read.
    if (copy.get(CONSENT) instanceof Map<?, ?> consent)
      copy.put(CONSENT, new LinkedHashMap<>(consent));
    return copy;
  }

  private void own() {
    if (owned) return;
    fields = new LinkedHashMap<>(fields);
    owned = true;
  }

  private Context set(String key, Object value) {
    Object plain = value instanceof SessionId id ? id.value() : value;
    own();
    if (plain == null) fields.remove(key);
    else fields.put(key, plain);
    return this;
  }
}
