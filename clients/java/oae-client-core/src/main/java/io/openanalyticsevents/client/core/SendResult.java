package io.openanalyticsevents.client.core;

import java.util.Set;

/** One transport attempt expressed in delivery terms. */
public record SendResult(
    Kind kind, Set<Integer> rejected, String code, String detail, Long afterMs, Long atMs) {
  public enum Kind {
    ACCEPTED,
    RETRY,
    REFUSED
  }

  public static SendResult accepted(Set<Integer> rejected, String detail) {
    return new SendResult(Kind.ACCEPTED, rejected, null, detail, null, null);
  }

  public static SendResult retry(String detail, Long afterMs, Long atMs) {
    return new SendResult(Kind.RETRY, Set.of(), null, detail, afterMs, atMs);
  }

  public static SendResult refused(String code, String detail) {
    return new SendResult(Kind.REFUSED, Set.of(), code, detail, null, null);
  }
}
