package io.openanalyticsevents.model;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.openanalyticsevents.model.traits.GroupTraits;
import io.openanalyticsevents.model.traits.UserTraits;
import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** The calls in use: built from fields, changed after they were given maps, and printed. */
final class CallsTest {

  @Test
  void typedSettersWorkOnMapsTheApplicationCannotChange() {
    Context context = Context.of(Map.of("consent", Map.of("ads", true)));
    context.sessionId("s").consent("marketing", false);
    assertEquals(Map.of("ads", true, "marketing", false), context.consent());
    UserTraits user = UserTraits.ofMap(Map.of("plan", "free")).email("e@x.io");
    assertEquals("e@x.io", user.email());
    GroupTraits group = GroupTraits.ofMap(Map.of("plan", "free")).name("n");
    assertEquals("n", group.name());
  }

  @Test
  void theMapsOfTheApplicationAreNotChanged() {
    Map<String, Object> consent = new LinkedHashMap<>(Map.of("ads", true));
    Map<String, Object> given = new LinkedHashMap<>(Map.of("consent", consent));
    Context.of(given).sessionId("s").consent("marketing", true);
    UserTraits.ofMap(given).email("e@x.io");
    assertEquals(Map.of("consent", Map.of("ads", true)), given);
  }

  @Test
  void typedGettersGiveNothingForAValueOfAnotherType() {
    Context context = Context.of(Map.of("traceparent", 1, "ip", 2, "consent", "all"));
    assertNull(context.traceparent());
    assertNull(context.ip());
    assertNull(context.consent());
    assertNull(UserTraits.ofMap(Map.of("email", 3)).email());
    assertNull(GroupTraits.ofMap(Map.of("name", 3)).name());
    assertNull(new Context().oae(OaeContext.current()).oae(null).get("oae"));
  }

  @Test
  void aCallBuiltFromFieldsHasItsTypedFields() {
    Map<String, Object> traits = Map.of("plan", "free");
    Track track = (Track) Calls.of(CallType.TRACK, Map.of("userId", "u", "event", "e"));
    assertEquals("e", track.event().value());
    assertTrue(Rules.isSendable(track));
    Group group = (Group) Calls.of(CallType.GROUP, Map.of("groupId", "g", "traits", traits));
    assertEquals("g", group.groupId().value());
    assertEquals(traits, group.traits().toMap());
    Alias alias = (Alias) Calls.of(CallType.ALIAS, Map.of("previousId", "p"));
    assertEquals("p", alias.previousId().value());
    Page page = (Page) Calls.of(CallType.PAGE, Map.of("name", "n", "category", "c"));
    assertEquals("n", page.name());
    assertEquals("c", page.category());
    Identify identify = (Identify) Calls.of(CallType.IDENTIFY, Map.of("traits", traits));
    assertEquals(traits, identify.traits().toMap());
    assertEquals(
        Map.of("event", 1), Calls.of(CallType.TRACK, Map.of("event", 1)).toFields()); // as given
  }

  @Test
  void emptyPropertiesTheApplicationGaveAreSent() {
    for (Call<?> call :
        new Call<?>[] {
          new Track().properties(Map.of()),
          new Page().properties(Map.of()),
          new Screen().properties(Map.of())
        }) {
      assertEquals(Map.of("properties", Map.of()), call.toFields());
    }
    assertEquals(Map.of(), new Track().property("n", null).toFields());
  }

  @Test
  void aTypedCallIsJudgedAsItsFieldsAre() {
    Track track = new Track().userId("u").event("e").put("context", "no");
    assertFalse(Rules.isSendable(track));
  }

  @Test
  void printingACallShowsNoValues() {
    String text =
        new Identify().userId("secret-user").put("writeKey", "secret-key").toString()
            + Calls.of(CallType.TRACK, Map.of("event", "secret event"));
    assertFalse(text.contains("secret"), text);
  }
}
