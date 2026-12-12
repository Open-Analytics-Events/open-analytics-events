package io.openanalyticsevents.receiver;

import java.util.Objects;
import java.util.Set;

/** One sender of events, chosen by its write key. */
public record Source(
    String id,
    String writeKey,
    Set<String> allowedOrigins,
    UnplannedMode unplannedMode,
    boolean keepIp) {
  public Source {
    if (id == null || id.isBlank() || writeKey == null || writeKey.isBlank())
      throw new IllegalArgumentException("A source needs an id and a write key");
    Objects.requireNonNull(unplannedMode, "unplannedMode");
    allowedOrigins = Set.copyOf(allowedOrigins);
  }

  /** Leaves the write key out, so that a logged source does not leak it. */
  @Override
  public String toString() {
    return "Source[id=" + id + ", unplannedMode=" + unplannedMode + "]";
  }

  public enum UnplannedMode {
    ALLOW,
    REJECT,
    QUARANTINE
  }
}
