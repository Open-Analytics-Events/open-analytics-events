package io.openanalyticsevents.receiver;

import java.security.SecureRandom;
import java.util.UUID;

/** UUID version 7 (RFC 9562), for messages sent without a messageId ({@code CE-id}). */
final class MessageIds {
  private static final SecureRandom RANDOM = new SecureRandom();

  private MessageIds() {}

  static String next(long epochMillis) {
    long high = (epochMillis << 16) | 0x7000 | RANDOM.nextInt(1 << 12);
    long low = (RANDOM.nextLong() >>> 2) | Long.MIN_VALUE;
    return new UUID(high, low).toString();
  }
}
