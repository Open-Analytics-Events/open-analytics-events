package io.openanalyticsevents.receiver;

import java.util.Objects;
import java.util.Set;

/** One sender of events, chosen by its write key. */
public record Source(
    String id,
    String writeKey,
    Set<String> allowedOrigins,
    UnplannedMode unplannedMode,
    boolean keepIp,
    PiiAction piiAction) {
  public Source(
      String id,
      String writeKey,
      Set<String> allowedOrigins,
      UnplannedMode unplannedMode,
      boolean keepIp) {
    this(id, writeKey, allowedOrigins, unplannedMode, keepIp, PiiAction.HASH);
  }

  public Source {
    if (id == null || id.isBlank() || writeKey == null || writeKey.isBlank())
      throw new IllegalArgumentException("A source needs an id and a write key");
    Objects.requireNonNull(unplannedMode, "unplannedMode");
    Objects.requireNonNull(piiAction, "piiAction");
    allowedOrigins = Set.copyOf(allowedOrigins);
  }

  /** Leaves the write key out, so that a logged source does not leak it. */
  @Override
  public String toString() {
    return "Source[id="
        + id
        + ", unplannedMode="
        + unplannedMode
        + ", piiAction="
        + piiAction
        + "]";
  }

  public enum UnplannedMode {
    ALLOW,
    REJECT,
    QUARANTINE
  }

  public enum PiiAction {
    HASH,
    DROP,
    ALLOW
  }
}
