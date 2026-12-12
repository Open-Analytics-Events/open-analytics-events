package io.openanalyticsevents.model;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import build.buf.validate.FieldRules;
import build.buf.validate.ValidateProto;
import com.google.protobuf.Descriptors.Descriptor;
import com.google.protobuf.Descriptors.FieldDescriptor;
import com.google.protobuf.Message;
import io.openanalyticsevents.model.traits.GroupTraits;
import io.openanalyticsevents.model.traits.UserTraits;
import io.openanalyticsevents.oae.v1.Address;
import io.openanalyticsevents.oae.v1.Alias;
import io.openanalyticsevents.oae.v1.Batch;
import io.openanalyticsevents.oae.v1.CommonFields;
import io.openanalyticsevents.oae.v1.Context;
import io.openanalyticsevents.oae.v1.Context.OaeContext;
import io.openanalyticsevents.oae.v1.Group;
import io.openanalyticsevents.oae.v1.Identify;
import io.openanalyticsevents.oae.v1.Organization;
import io.openanalyticsevents.oae.v1.Page;
import io.openanalyticsevents.oae.v1.Screen;
import io.openanalyticsevents.oae.v1.Track;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.lang.reflect.ParameterizedType;
import java.lang.reflect.Type;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.jar.JarFile;
import java.util.stream.Stream;
import java.util.zip.ZipEntry;
import org.junit.jupiter.api.Test;

/**
 * The hand-written domain layer against the generated protobuf types (ADR-007): every message of
 * the generated model has a counterpart here, and every field of it has a getter in that
 * counterpart, or this test fails and names the field.
 */
final class CounterpartTest {

  /** The generated messages with no domain type on purpose, and why. */
  private static final Map<Descriptor, String> WITHOUT_COUNTERPART =
      Map.of(
          Batch.getDescriptor(), "the batch is the binding's envelope, not a model concept",
          Context.getDescriptor().getNestedTypes().get(0), "protobuf's synthetic map entry");

  /**
   * The generated message, and the domain classes that together are its counterpart, searched in
   * order.
   */
  private static final Map<Descriptor, List<Class<?>>> COUNTERPARTS = counterparts();

  private static final String DOMAIN = "io.openanalyticsevents.model.";

  private static Map<Descriptor, List<Class<?>>> counterparts() {
    Map<Descriptor, List<Class<?>>> counterparts = new LinkedHashMap<>();
    counterparts.put(Identify.getDescriptor(), call(domain("Identify")));
    counterparts.put(Track.getDescriptor(), call(domain("Track")));
    counterparts.put(Page.getDescriptor(), call(domain("Page")));
    counterparts.put(Screen.getDescriptor(), call(domain("Screen")));
    counterparts.put(Group.getDescriptor(), call(domain("Group")));
    counterparts.put(Alias.getDescriptor(), call(domain("Alias")));
    // The fields every message may carry: the delivery fields are on the message, the rest on the
    // call,
    // and the fields that several calls share are on the calls that have them.
    counterparts.put(
        CommonFields.getDescriptor(),
        List.of(domain("Message"), domain("Call"), domain("Page"), domain("Identify")));
    counterparts.put(Context.getDescriptor(), List.of(domain("Context")));
    counterparts.put(OaeContext.getDescriptor(), List.of(domain("OaeContext")));
    counterparts.put(
        io.openanalyticsevents.oae.v1.UserTraits.getDescriptor(),
        List.of(domain("traits.UserTraits")));
    counterparts.put(
        io.openanalyticsevents.oae.v1.GroupTraits.getDescriptor(),
        List.of(domain("traits.GroupTraits")));
    counterparts.put(Address.getDescriptor(), List.of(domain("traits.Address")));
    counterparts.put(Organization.getDescriptor(), List.of(domain("traits.Organization")));
    return counterparts;
  }

  /** A call's counterpart: the call itself, then what every call and every message carry. */
  private static List<Class<?>> call(Class<?> domain) {
    return List.of(domain, domain("Call"), domain("Message"));
  }

  /** A domain class by its simple name: the generated types have the same names. */
  private static Class<?> domain(String simpleName) {
    try {
      return Class.forName(DOMAIN + simpleName);
    } catch (ClassNotFoundException e) {
      throw new IllegalStateException(e);
    }
  }

  /**
   * Every message of the generated model, by full name: the generated classes are read from where
   * the module was built (a directory or a jar), so a new message is seen without naming it here.
   */
  private static List<String> generatedMessages() throws Exception {
    Path built =
        Path.of(Identify.class.getProtectionDomain().getCodeSource().getLocation().toURI());
    String folder = Identify.class.getPackageName().replace('.', '/') + "/";
    List<String> entries;
    if (Files.isDirectory(built)) {
      try (Stream<Path> files = Files.list(built.resolve(folder))) {
        entries = files.map(file -> folder + file.getFileName()).toList();
      }
    } else {
      try (JarFile jar = new JarFile(built.toFile())) {
        entries =
            jar.stream().map(ZipEntry::getName).filter(name -> name.startsWith(folder)).toList();
      }
    }
    List<String> names = new ArrayList<>();
    for (String entry : entries) {
      if (!entry.endsWith(".class") || entry.contains("$")) continue;
      Class<?> type = Class.forName(entry.substring(0, entry.length() - 6).replace('/', '.'));
      if (!Message.class.isAssignableFrom(type) || type.isInterface()) continue;
      Descriptor descriptor = (Descriptor) type.getMethod("getDescriptor").invoke(null);
      names.add(descriptor.getFullName());
      descriptor.getNestedTypes().forEach(nested -> names.add(nested.getFullName()));
    }
    return names;
  }

  @Test
  void coversEveryMessageOfTheGeneratedModel() throws Exception {
    List<String> covered = new ArrayList<>();
    for (Descriptor descriptor : COUNTERPARTS.keySet()) covered.add(descriptor.getFullName());
    for (Descriptor descriptor : WITHOUT_COUNTERPART.keySet())
      covered.add(descriptor.getFullName());
    covered.sort(String::compareTo);
    List<String> generated = generatedMessages();
    generated.sort(String::compareTo);
    assertEquals(generated, covered);
  }

  @Test
  void givesEveryFieldOfEveryGeneratedMessageAGetter() {
    List<String> missing = new ArrayList<>();
    int fields = 0;
    for (Map.Entry<Descriptor, List<Class<?>>> entry : COUNTERPARTS.entrySet()) {
      for (FieldDescriptor field : entry.getKey().getFields()) {
        fields++;
        String name = field.getJsonName();
        boolean found = false;
        for (Class<?> domain : entry.getValue()) {
          if (hasGetter(domain, name)) found = true;
        }
        if (!found) missing.add(entry.getKey().getName() + "." + name);
      }
    }
    assertTrue(fields > 80, "fields: " + fields);
    assertEquals(List.of(), missing);
  }

  /**
   * Public no-argument methods on domain classes that are not fields of the generated model, with
   * the reason. Anything else on a domain class that is not in the generated message fails the
   * test.
   */
  private static final Map<String, String> EXTRA_DOMAIN_GETTERS =
      Map.of(
          "toFields", "serializes a call's fields to an untyped map for encoding",
          "toMap", "serializes a domain object to an untyped map for encoding",
          "identity", "convenience view grouping userId and anonymousId on a call",
          "call", "returns the underlying Call carried by a Message");

  /**
   * Extra getters allowed only for a specific generated message (by descriptor), with the reason.
   */
  private static final Map<Descriptor, Map<String, String>> EXTRA_DESCRIPTOR_GETTERS =
      Map.of(
          CommonFields.getDescriptor(),
          Map.of(
              "type",
              "discriminant of every call; in proto each call message declares its own const type"));

  @Test
  void keepsNoGetterThatTheGeneratedModelDoesNotHave() {
    List<String> extra = new ArrayList<>();
    for (Map.Entry<Descriptor, List<Class<?>>> entry : COUNTERPARTS.entrySet()) {
      Descriptor descriptor = entry.getKey();
      Set<String> protoFields = new LinkedHashSet<>();
      for (FieldDescriptor field : descriptor.getFields()) {
        protoFields.add(field.getJsonName());
      }
      Map<String, String> descriptorAllowed =
          EXTRA_DESCRIPTOR_GETTERS.getOrDefault(descriptor, Map.of());
      for (Class<?> domain : entry.getValue()) {
        for (String getter : publicGetters(domain)) {
          if (!protoFields.contains(getter)
              && !EXTRA_DOMAIN_GETTERS.containsKey(getter)
              && !descriptorAllowed.containsKey(getter)) {
            extra.add(descriptor.getName() + " (" + domain.getSimpleName() + ")." + getter);
          }
        }
      }
    }
    assertEquals(List.of(), extra);
  }

  @Test
  void keepsNoOutdatedException() {
    List<String> outdated = new ArrayList<>();
    Set<String> keys = new LinkedHashSet<>();
    Set<String> names = new LinkedHashSet<>();
    Set<String> extras = new LinkedHashSet<>();
    COUNTERPARTS.forEach((descriptor, domains) -> {
      Set<String> fields = new LinkedHashSet<>();
      descriptor.getFields().forEach(field -> fields.add(field.getJsonName()));
      names.addAll(fields);
      fields.forEach(field -> keys.add(descriptor.getName() + "." + field));
      for (Class<?> domain : domains) {
        for (String getter : publicGetters(domain)) {
          if (!fields.contains(getter)) extras.add(getter);
        }
      }
      EXTRA_DESCRIPTOR_GETTERS
          .getOrDefault(descriptor, Map.of())
          .keySet()
          .forEach(getter -> {
            boolean used =
                !fields.contains(getter)
                    && domains.stream().anyMatch(d -> publicGetters(d).contains(getter));
            if (!used) outdated.add(descriptor.getName() + "." + getter);
          });
    });
    EXTRA_DOMAIN_GETTERS.keySet().stream().filter(g -> !extras.contains(g)).forEach(outdated::add);
    DELIBERATE_STRING_TYPES.keySet().stream()
        .filter(n -> !names.contains(n))
        .forEach(outdated::add);
    DELIBERATE_STRUCT_TYPES.keySet().stream().filter(n -> !keys.contains(n)).forEach(outdated::add);
    assertEquals(List.of(), outdated);
  }

  /**
   * Public, non-static, non-void, no-argument methods declared on the class or its superclasses,
   * excluding {@link Object} overrides ({@code toString}, {@code hashCode}).
   */
  private static Set<String> publicGetters(Class<?> domain) {
    Set<String> names = new LinkedHashSet<>();
    for (Class<?> c = domain; c != null && c != Object.class; c = c.getSuperclass()) {
      for (Method method : c.getDeclaredMethods()) {
        int mods = method.getModifiers();
        if (!Modifier.isPublic(mods) || Modifier.isStatic(mods)) continue;
        if (method.isSynthetic() || method.isBridge()) continue;
        if (method.getParameterCount() != 0 || method.getReturnType() == void.class) continue;
        String name = method.getName();
        if (name.equals("toString") || name.equals("hashCode")) continue;
        names.add(name);
      }
    }
    return names;
  }

  /**
   * Deliberate differences between a protobuf field's direct Java type and its domain getter's
   * return type, keyed by field jsonName (when shared across messages) or {@code Message.field},
   * with the expected domain class and reason.
   */
  private static final Map<String, Class<?>> DELIBERATE_STRING_TYPES =
      Map.ofEntries(
          Map.entry("type", CallType.class),
          Map.entry("messageId", MessageId.class),
          Map.entry("userId", UserId.class),
          Map.entry("anonymousId", AnonymousId.class),
          Map.entry("event", EventName.class),
          Map.entry("groupId", GroupId.class),
          Map.entry("previousId", PreviousId.class),
          Map.entry("sessionId", SessionId.class),
          Map.entry("timestamp", Instant.class),
          Map.entry("sentAt", Instant.class));

  private static final Map<String, Class<?>> DELIBERATE_STRUCT_TYPES =
      Map.of(
          "Identify.traits", UserTraits.class,
          "Group.traits", GroupTraits.class,
          "CommonFields.traits", UserTraits.class);

  /**
   * Fields marked {@code (buf.validate.field).required = true} in proto. Java calls use fluent
   * builders with nullable fields checked by {@link Rules#isSendable}; this set ensures a newly
   * required field in proto cannot go unnoticed here.
   */
  private static final Set<String> KNOWN_REQUIRED_FIELDS =
      Set.of(
          "Identify.type",
          "Track.type",
          "Track.event",
          "Page.type",
          "Screen.type",
          "Group.type",
          "Group.groupId",
          "Alias.type",
          "Alias.userId",
          "Alias.previousId");

  @Test
  void matchesTheTypeAndRequirednessOfEveryGeneratedField() {
    List<String> mismatches = new ArrayList<>();
    Set<String> protoRequired = new LinkedHashSet<>();
    for (Map.Entry<Descriptor, List<Class<?>>> entry : COUNTERPARTS.entrySet()) {
      Descriptor descriptor = entry.getKey();
      for (FieldDescriptor field : descriptor.getFields()) {
        String key = descriptor.getName() + "." + field.getJsonName();
        if (isProtoRequired(field)) protoRequired.add(key);
        Method getter = findGetter(entry.getValue(), field.getJsonName());
        if (getter == null) {
          mismatches.add(key + " (missing getter)");
          continue;
        }
        String error = checkType(descriptor.getName(), field, getter.getGenericReturnType());
        if (error != null) mismatches.add(key + " (" + error + ")");
      }
    }
    assertEquals(List.of(), mismatches);
    assertEquals(KNOWN_REQUIRED_FIELDS, protoRequired);
  }

  private static boolean isProtoRequired(FieldDescriptor field) {
    if (!field.getOptions().hasExtension(ValidateProto.field)) return false;
    FieldRules rules = field.getOptions().getExtension(ValidateProto.field);
    return rules.getRequired();
  }

  private static Method findGetter(List<Class<?>> domains, String name) {
    for (Class<?> domain : domains) {
      for (Class<?> c = domain; c != null && c != Object.class; c = c.getSuperclass()) {
        for (Method method : c.getDeclaredMethods()) {
          if (method.getName().equals(name) && method.getParameterCount() == 0) return method;
        }
      }
    }
    return null;
  }

  private static String checkType(String parentName, FieldDescriptor field, Type actual) {
    if (!isProtoRequired(field)
        && actual instanceof ParameterizedType pt
        && pt.getRawType() == Optional.class) {
      actual = pt.getActualTypeArguments()[0];
    }
    if (field.isMapField()) {
      if (!(actual instanceof ParameterizedType pt) || pt.getRawType() != Map.class) {
        return "expected Map, got " + actual.getTypeName();
      }
      FieldDescriptor keyField = field.getMessageType().findFieldByName("key");
      FieldDescriptor valField = field.getMessageType().findFieldByName("value");
      String keyErr = checkScalarOrMessage(parentName, keyField, pt.getActualTypeArguments()[0]);
      if (keyErr != null) return "map key: " + keyErr;
      String valErr = checkScalarOrMessage(parentName, valField, pt.getActualTypeArguments()[1]);
      if (valErr != null) return "map value: " + valErr;
      return null;
    }
    if (field.isRepeated()) {
      if (!(actual instanceof ParameterizedType pt) || pt.getRawType() != List.class) {
        return "expected List, got " + actual.getTypeName();
      }
      String elemErr = checkScalarOrMessage(parentName, field, pt.getActualTypeArguments()[0]);
      return elemErr == null ? null : "list element: " + elemErr;
    }
    return checkScalarOrMessage(parentName, field, actual);
  }

  private static String checkScalarOrMessage(
      String parentName, FieldDescriptor field, Type actual) {
    String key = parentName + "." + field.getJsonName();
    return switch (field.getJavaType()) {
      case STRING -> {
        Class<?> expected = DELIBERATE_STRING_TYPES.getOrDefault(field.getJsonName(), String.class);
        yield actual.equals(expected)
            ? null
            : "expected " + expected.getSimpleName() + ", got " + actual.getTypeName();
      }
      case INT ->
          actual.equals(Integer.class) || actual.equals(int.class)
              ? null
              : "expected Integer/int, got " + actual.getTypeName();
      case LONG ->
          actual.equals(Long.class) || actual.equals(long.class)
              ? null
              : "expected Long/long, got " + actual.getTypeName();
      case BOOLEAN ->
          actual.equals(Boolean.class) || actual.equals(boolean.class)
              ? null
              : "expected Boolean/boolean, got " + actual.getTypeName();
      case DOUBLE ->
          actual.equals(Double.class) || actual.equals(double.class)
              ? null
              : "expected Double/double, got " + actual.getTypeName();
      case FLOAT ->
          actual.equals(Float.class) || actual.equals(float.class)
              ? null
              : "expected Float/float, got " + actual.getTypeName();
      case MESSAGE -> {
        Descriptor nested = field.getMessageType();
        if (nested.getFullName().equals("google.protobuf.Struct")) {
          Class<?> deliberate = DELIBERATE_STRUCT_TYPES.get(key);
          if (deliberate != null) {
            yield actual.equals(deliberate)
                ? null
                : "expected " + deliberate.getSimpleName() + ", got " + actual.getTypeName();
          }
          if (actual instanceof ParameterizedType pt
              && pt.getRawType() == Map.class
              && pt.getActualTypeArguments()[0].equals(String.class)
              && pt.getActualTypeArguments()[1].equals(Object.class)) {
            yield null;
          }
          yield "expected Map<String, Object>, got " + actual.getTypeName();
        }
        List<Class<?>> counterparts = COUNTERPARTS.get(nested);
        if (counterparts == null || counterparts.isEmpty()) {
          yield "no counterpart for nested message " + nested.getFullName();
        }
        Class<?> expected = counterparts.get(0);
        yield actual.equals(expected)
            ? null
            : "expected " + expected.getSimpleName() + ", got " + actual.getTypeName();
      }
      default -> "unsupported proto type " + field.getJavaType();
    };
  }

  /** A no-argument method of the class or of a superclass, not of {@link Object}. */
  private static boolean hasGetter(Class<?> domain, String name) {
    for (Class<?> c = domain; c != null && c != Object.class; c = c.getSuperclass()) {
      for (Method method : c.getDeclaredMethods()) {
        if (method.getName().equals(name) && method.getParameterCount() == 0) return true;
      }
    }
    return false;
  }
}
