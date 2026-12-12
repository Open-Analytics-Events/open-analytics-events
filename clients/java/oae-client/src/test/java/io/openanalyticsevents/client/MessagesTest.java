package io.openanalyticsevents.client;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.openanalyticsevents.client.core.Messages;
import io.openanalyticsevents.model.Alias;
import io.openanalyticsevents.model.CallType;
import io.openanalyticsevents.model.Calls;
import io.openanalyticsevents.model.Group;
import io.openanalyticsevents.model.Identify;
import io.openanalyticsevents.model.Page;
import io.openanalyticsevents.model.Screen;
import io.openanalyticsevents.model.Track;
import io.openanalyticsevents.model.traits.UserTraits;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Stream;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;

class MessagesTest {
  private static final JacksonJsonCodec JSON = new JacksonJsonCodec();
  private static final Messages.Stamp STAMP =
      new Messages.Stamp(
          "0192a0de-0f3a-7cc0-8f2e-000000000000",
          Instant.parse("2026-12-10T00:00:00Z"),
          null,
          null,
          Map.of());
  private static final Set<String> LIBRARY_RULES =
      Set.of(
          "M-call-required",
          "M-track-event",
          "M-group-id",
          "M-alias-previous-id",
          "M-alias-user-id",
          "M-identity-least-one",
          "M-identity-ids",
          "M-object-fields");

  @TestFactory
  Stream<DynamicTest> tckMessageCases() throws IOException {
    Path directory = Path.of("../../../spec/tck/messages").toAbsolutePath().normalize();
    assertTrue(Files.isDirectory(directory), directory.toString());
    try (Stream<Path> paths = Files.list(directory)) {
      return paths
          .filter(path -> path.toString().endsWith(".json"))
          .sorted()
          .map(path -> messageTest(read(path)))
          .toList()
          .stream();
    }
  }

  private DynamicTest messageTest(Map<String, Object> testCase) {
    String id = (String) testCase.get("id");
    return DynamicTest.dynamicTest(
        id,
        () -> {
          Map<String, Object> expected = object(testCase.get("message"));
          if (testCase.get("schema").equals("batch")) {
            assertNotNull(expected.get("batch"));
            return;
          }
          if (!Boolean.TRUE.equals(testCase.get("valid")) && !isLibraryCheck(testCase)) return;
          CallType type = CallType.valueOf(((String) expected.get("type")).toUpperCase());
          Map<String, Object> fields = new LinkedHashMap<>(expected);
          fields.remove("type");
          fields.remove("messageId");
          Map<String, Object> built = Messages.build(Calls.of(type, fields), STAMP);
          if (Boolean.TRUE.equals(testCase.get("valid"))) {
            assertNotNull(built);
            for (Map.Entry<String, Object> entry : expected.entrySet()) {
              if (!entry.getKey().equals("messageId")) {
                Object expectedValue = entry.getValue();
                if (entry.getKey().equals("context")) {
                  Map<String, Object> context = new LinkedHashMap<>(object(expectedValue));
                  context.put("oae", Map.of("specVersion", "1.0"));
                  expectedValue = context;
                }
                assertEquals(expectedValue, built.get(entry.getKey()), entry.getKey());
              }
            }
            assertEquals(STAMP.messageId(), built.get("messageId"));
            assertEquals(Map.of("specVersion", "1.0"), object(built.get("context")).get("oae"));
          } else if (isLibraryCheck(testCase)) {
            assertNull(built);
          }
        });
  }

  private boolean isLibraryCheck(Map<String, Object> testCase) {
    Map<String, Object> reason = object(testCase.get("reason"));
    return LIBRARY_RULES.contains(reason.get("rule"))
        && !List.of("/type", "/messageId").contains(reason.get("pointer"));
  }

  @Test
  void copiesFieldsAndReplacesReservedContext() {
    Map<String, Object> properties = new HashMap<>();
    properties.put("plan", "free");
    Messages.Stamp stamp =
        new Messages.Stamp("id-1", STAMP.timestamp(), "visitor-1", "session-1", Map.of());
    Map<String, Object> fields =
        new HashMap<>(
            Map.of(
                "event",
                "a",
                "properties",
                properties,
                "context",
                Map.of("page", Map.of("path", "/"))));
    Map<String, Object> message = Messages.build(Calls.of(CallType.TRACK, fields), stamp);
    properties.put("plan", "paid");
    assertEquals(Map.of("plan", "free"), message.get("properties"));
    assertEquals("session-1", object(message.get("context")).get("sessionId"));
    assertEquals(Map.of("specVersion", "1.0"), object(message.get("context")).get("oae"));
  }

  @Test
  void rejectsCyclesAndCountsEventCodePoints() {
    Map<String, Object> cycle = new HashMap<>();
    cycle.put("self", cycle);
    assertNull(Messages.build(new Page().userId("u").properties(cycle), STAMP));
    String event = "😀".repeat(200);
    assertNotNull(Messages.build(new Track().userId("u").event(event), STAMP));
    assertNull(Messages.build(new Track().userId("u").event(event + "x"), STAMP));
  }

  @Test
  void buildsTheSixTypedCalls() {
    Messages.Stamp stamp =
        new Messages.Stamp("id-1", STAMP.timestamp(), "visitor-1", "session-1", Map.of());
    Map<String, Object> identify =
        Messages.build(
            new Identify().userId("u").traits(new UserTraits().email("e@x.io").put("custom", 1)),
            stamp);
    assertEquals(Map.of("email", "e@x.io", "custom", 1), identify.get("traits"));
    Map<String, Object> page =
        Messages.build(
            new Page().anonymousId("a").name("Home").category("docs").property("n", 1), stamp);
    assertEquals("docs", page.get("category"));
    assertEquals(Map.of("n", 1), page.get("properties"));
    assertEquals("screen", Messages.build(new Screen().anonymousId("a"), stamp).get("type"));
    Map<String, Object> group =
        Messages.build(new Group().userId("u").groupId("g").traits(Map.of("plan", "pro")), stamp);
    assertEquals("g", group.get("groupId"));
    assertEquals(Map.of("plan", "pro"), group.get("traits"));
    Map<String, Object> alias =
        Messages.build(
            new Alias().userId("u").previousId("a").put("_metadata", Map.of("k", 1)), stamp);
    assertEquals("a", alias.get("previousId"));
    assertEquals(Map.of("k", 1), alias.get("_metadata"));
  }

  @Test
  void aTypedCallWithABadValueIsInvalidNotThrown() {
    assertNull(Messages.build(new Track(), STAMP));
    assertNull(Messages.build(new Track().userId("u"), STAMP));
    assertNull(Messages.build(new Group().userId("u"), STAMP));
    assertNull(Messages.build(new Alias().anonymousId("a").previousId("p"), STAMP));
    assertNull(Messages.build(new Track().userId("").event("e"), STAMP));
    assertNull(
        Messages.build(
            new Track().userId("u").event("e").context(null).put("context", "no"), STAMP));
    assertNotNull(Messages.build(new Track().userId("u").event("e"), STAMP));
  }

  @Test
  void generatesUuidV7() {
    assertTrue(Messages.uuidV7().get().matches("[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-.*"));
  }

  @SuppressWarnings("unchecked")
  private static Map<String, Object> object(Object value) {
    return (Map<String, Object>) value;
  }

  @SuppressWarnings("unchecked")
  private static Map<String, Object> read(Path path) {
    try {
      return (Map<String, Object>) JSON.fromJson(Files.readString(path));
    } catch (IOException e) {
      throw new RuntimeException(e);
    }
  }
}
