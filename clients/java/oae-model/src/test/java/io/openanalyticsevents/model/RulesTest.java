package io.openanalyticsevents.model;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.openanalyticsevents.model.traits.UserTraits;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/**
 * The checks a library makes itself (B-invalid-call), and that a call never throws for a bad value.
 */
final class RulesTest {

  private static Map<String, Object> message(Object... pairs) {
    Map<String, Object> message = new java.util.LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) message.put((String) pairs[i], pairs[i + 1]);
    return message;
  }

  @Test
  void aTrackNeedsAnIdentityAndAFilledEventOfAtMost200CodePoints() {
    assertTrue(Rules.isSendable(message("type", "track", "event", "Signed up", "userId", "u")));
    assertTrue(
        Rules.isSendable(
            message(
                "type",
                "track",
                "event",
                "e",
                "anonymousId",
                "a",
                "properties",
                Map.of("big", 9_007_199_254_740_993L))));
    assertFalse(Rules.isSendable(message("type", "track", "userId", "u")));
    assertFalse(Rules.isSendable(message("type", "track", "event", "", "userId", "u")));
    assertTrue(Rules.isSendable(message("type", "track", "event", "é".repeat(200), "userId", "u")));
    assertFalse(
        Rules.isSendable(message("type", "track", "event", "é".repeat(201), "userId", "u")));
  }

  @Test
  void everyCallNeedsAnIdentityThatIsFilled() {
    assertFalse(Rules.isSendable(message("type", "identify")));
    assertFalse(Rules.isSendable(message("type", "identify", "userId", "")));
    assertFalse(Rules.isSendable(message("type", "identify", "userId", 42)));
    assertTrue(Rules.isSendable(message("type", "identify", "anonymousId", "a")));
    assertTrue(
        Rules.isSendable(message("type", "identify", "userId", "u", "traits", Map.of("age", 1))));
    assertFalse(Rules.isSendable(message("type", "identify", "userId", "u", "traits", List.of())));
  }

  @Test
  void groupAndAliasNeedTheirOwnFields() {
    assertTrue(Rules.isSendable(message("type", "group", "userId", "u", "groupId", "g")));
    assertFalse(Rules.isSendable(message("type", "group", "userId", "u")));
    assertTrue(Rules.isSendable(message("type", "alias", "userId", "u", "previousId", "p")));
    assertFalse(Rules.isSendable(message("type", "alias", "anonymousId", "a", "previousId", "p")));
    assertFalse(Rules.isSendable(message("type", "alias", "userId", "u", "previousId", "")));
  }

  @Test
  void openObjectsMustBeObjects() {
    assertFalse(Rules.isSendable(message("type", "page", "userId", "u", "properties", "no")));
    assertFalse(Rules.isSendable(message("type", "page", "userId", "u", "context", "no")));
    assertFalse(Rules.isSendable(message("type", "page", "userId", "u", "integrations", 1)));
    assertTrue(Rules.isSendable(message("type", "screen", "userId", "u")));
  }

  @Test
  void nothingThrowsWhateverTheValues() {
    assertFalse(Rules.isSendable((Map<String, Object>) null));
    assertFalse(Rules.isSendable((Call<?>) null));
    assertFalse(Rules.isSendable(message("type", "track", "event", 1, "userId", "u")));
    assertFalse(Rules.isSendable(message("type", List.of(), "userId", "u")));
    assertFalse(Rules.isSendable(message("type", "signed_up", "userId", "u")));
    assertDoesNotThrow(
        () -> Rules.isSendable(message("type", "track", "event", new Object(), "userId", "u")));
    assertDoesNotThrow(() -> {
      Track track = new Track();
      track.userId((String) null).event((String) null).property("n", null).put("x", null);
      assertFalse(Rules.isSendable(track));
    });
  }

  @Test
  void aCallKeepsTheMapsItIsGivenAndReadsThemOnlyWhenAsked() {
    Map<String, Object> broken =
        new java.util.AbstractMap<>() {
          @Override
          public java.util.Set<Entry<String, Object>> entrySet() {
            throw new java.util.ConcurrentModificationException();
          }
        };
    Track track = new Track().userId("u").event("e").properties(broken).context(Context.of(broken));
    assertDoesNotThrow(() -> {
      track.properties();
    });
    assertDoesNotThrow(() -> Rules.isSendable(track));
    // Reading the fields is the library's job, inside its own guard: here it throws, as any read
    // would.
    assertThrows(java.util.ConcurrentModificationException.class, track::toFields);
  }

  @Test
  void aCallBecomesTheFieldsOfItsMessage() {
    Track track =
        new Track()
            .userId("u")
            .event("Signed up")
            .timestamp(Instant.parse("2026-12-10T11:14:03.120Z"))
            .property("plan", "free")
            .put("_metadata", Map.of("source", "test"))
            .context(new Context().sessionId("s").consent("marketing", true));
    assertEquals(
        message(
            "userId",
            "u",
            "timestamp",
            Instant.parse("2026-12-10T11:14:03.120Z"),
            "context",
            message("sessionId", "s", "consent", message("marketing", true)),
            "_metadata",
            message("source", "test"),
            "event",
            "Signed up",
            "properties",
            message("plan", "free")),
        track.toFields());
    assertTrue(Rules.isSendable(track));
    Identify identify =
        new Identify()
            .anonymousId("a")
            .traits(new UserTraits().email("e@x.io").age(3).put("custom", 1));
    assertEquals(
        message("anonymousId", "a", "traits", message("email", "e@x.io", "age", 3, "custom", 1)),
        identify.toFields());
    assertEquals("alias", new Alias().type().wireName());
    Message message =
        new Message(new Alias().userId("u").previousId("p"), MessageId.of("m1"), null, null);
    assertEquals(
        message("userId", "u", "previousId", "p", "type", "alias", "messageId", "m1"),
        message.toMap());
  }
}
