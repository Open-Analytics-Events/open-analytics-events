package io.openanalyticsevents.model;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

/**
 * A call as it travels: the call and its delivery fields (spec/model.md, "Fields every message may
 * carry"). A library builds one from a {@link Call}; the delivery itself (the transport, retries,
 * reports) is not part of the model.
 */
public record Message(Call<?> call, MessageId messageId, Instant sentAt, String writeKey) {

  public CallType type() {
    return call.type();
  }

  /** When the application made the call, when it said so. */
  public Optional<Instant> timestamp() {
    return Optional.ofNullable(call.timestamp());
  }

  public Message withSentAt(Instant sentAt) {
    return new Message(call, messageId, sentAt, writeKey);
  }

  /**
   * The message as the JSON object of the binding: the call's fields, then the delivery fields. The
   * maps inside are the call's own, so a library copies them once the application is done with the
   * call.
   */
  public Map<String, Object> toMap() {
    Map<String, Object> message = new LinkedHashMap<>(call.toFields());
    message.put("type", call.type().wireName());
    if (messageId != null) message.put("messageId", messageId.value());
    if (sentAt != null) message.put("sentAt", sentAt);
    if (writeKey != null) message.put("writeKey", writeKey);
    return message;
  }
}
