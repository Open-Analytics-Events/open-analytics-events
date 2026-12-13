package io.openanalyticsevents.receiver;

import com.networknt.schema.Error;
import com.networknt.schema.Schema;
import com.networknt.schema.SchemaRegistry;
import com.networknt.schema.SpecificationVersion;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.yaml.snakeyaml.LoaderOptions;
import org.yaml.snakeyaml.Yaml;
import org.yaml.snakeyaml.constructor.SafeConstructor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** The tracking plan and its schemas, read once from a directory. */
public final class Registry {
  private static final List<String> CALLS =
      List.of("identify", "track", "page", "screen", "group", "alias");
  private final String typePrefix;
  private final String baseUri;
  private final Map<String, Entry> core = new HashMap<>();
  private final Map<String, List<Version>> tracks = new HashMap<>();

  private Registry(String typePrefix, String baseUri) {
    this.typePrefix = typePrefix;
    this.baseUri = baseUri;
  }

  /** Reads {@code plan.yaml}, the core schemas and the event schemas under {@code directory}. */
  public static Registry load(Path directory) throws IOException {
    return load(directory, directory);
  }

  static Registry load(Path directory, Path coreDirectory) throws IOException {
    JsonMapper mapper = IngestSchemas.mapper();
    Map<String, Object> plan =
        new Yaml(new SafeConstructor(new LoaderOptions()))
            .load(Files.readString(directory.resolve("plan.yaml")));
    if (!(plan.get("type_prefix") instanceof String prefix)
        || !(plan.get("registry_base_url") instanceof String base))
      throw new IllegalArgumentException("plan.yaml needs type_prefix and registry_base_url");
    var registry = new Registry(prefix, base.replaceAll("/+$", ""));
    Map<String, String> schemaTexts = new HashMap<>();
    Map<String, JsonNode> coreNodes = new HashMap<>();
    for (String call : CALLS) {
      String relative = "core/" + call + "/1.0.0.schema.json";
      JsonNode schema = mapper.readTree(coreDirectory.resolve(relative));
      coreNodes.put(call, schema);
      // Event schemas may refer to a core schema by its own $id or by the plan's address of it.
      schemaTexts.put(registry.schemaUri(relative), schema.toString());
      schemaTexts.put(schema.path("$id").asString(registry.schemaUri(relative)), schema.toString());
    }
    var factory =
        SchemaRegistry.withDefaultDialect(
            SpecificationVersion.DRAFT_2020_12,
            builder ->
                builder
                    .schemas(schemaTexts)
                    .schemaRegistryConfig(
                        com.networknt.schema.SchemaRegistryConfig.builder()
                            .formatAssertionsEnabled(true)
                            .build()));
    for (String call : CALLS) {
      String relative = "core/" + call + "/1.0.0.schema.json";
      registry.core.put(
          call, new Entry(compile(factory, coreNodes.get(call)), registry.schemaUri(relative)));
    }
    List<Map<String, Object>> events =
        (List<Map<String, Object>>) plan.getOrDefault("events", List.of());
    for (var event : events) {
      if (!"track".equals(event.get("call"))) continue;
      String slug = OaeReceiver.slug((String) event.get("name"));
      Map<Integer, Map<String, Object>> byMajor = new HashMap<>();
      for (var version : (List<Map<String, Object>>) event.get("versions")) {
        String status = String.valueOf(version.get("status"));
        if (status.equals("retired") || status.equals("draft")) continue;
        int major = Integer.parseInt(String.valueOf(version.get("version")).split("\\.")[0]);
        byMajor.merge(
            major,
            version,
            (a, b) ->
                compareVersion(String.valueOf(a.get("version")), String.valueOf(b.get("version")))
                        >= 0
                    ? a
                    : b);
      }
      for (var version : byMajor.values()) {
        String number = String.valueOf(version.get("version"));
        String relative = "events/track/" + slug + "/" + number + ".schema.json";
        Path file = directory.resolve(relative);
        if (!Files.exists(file)) {
          relative = "events/track/" + slug + "/" + number + ".json";
          file = directory.resolve(relative);
        }
        JsonNode schema = mapper.readTree(file);
        String uri = schema.path("$id").asString(registry.schemaUri(relative));
        var item =
            new Version(
                Integer.parseInt(number.split("\\.")[0]),
                number,
                String.valueOf(version.get("status")),
                sunset(version.get("sunset")),
                compile(factory, schema),
                uri,
                privacyPolicy(schema));
        registry.tracks.computeIfAbsent(slug, ignored -> new ArrayList<>()).add(item);
      }
    }
    for (var versions : registry.tracks.values()) {
      versions.sort(
          Comparator.<Version>comparingInt(v -> v.status.equals("deprecated") ? 1 : 0)
              .thenComparing(Comparator.comparingInt((Version v) -> v.major).reversed()));
    }
    return registry;
  }

  String typePrefix() {
    return typePrefix;
  }

  boolean planned(String slug) {
    return tracks.containsKey(slug);
  }

  List<Error> validateCore(String call, JsonNode data) {
    return core.get(call).schema.validate(data);
  }

  String coreSchema(String call) {
    return core.get(call).uri;
  }

  Result validateTrack(String slug, JsonNode data, LocalDate today) {
    List<Version> candidates = tracks.get(slug);
    if (candidates == null) return new Result(false, true, null, List.of());
    List<Error> errors = List.of();
    boolean matched = false;
    for (var version : candidates) {
      if (version.status.equals("deprecated")
          && version.sunset != null
          && today.isAfter(version.sunset)) continue;
      matched = true;
      var current = version.schema.validate(data);
      if (current.isEmpty()) return new Result(true, true, version, List.of());
      if (errors.isEmpty()) errors = current;
    }
    return new Result(false, matched, null, errors);
  }

  /** Compiles at load time, so that a broken reference fails there and not on a request. */
  private static Schema compile(SchemaRegistry factory, JsonNode node) {
    Schema schema = factory.getSchema(node);
    schema.initializeValidators();
    return schema;
  }

  /** YAML reads an unquoted date as midnight UTC. */
  private static LocalDate sunset(Object value) {
    if (value == null) return null;
    if (value instanceof java.util.Date date)
      return date.toInstant().atZone(ZoneOffset.UTC).toLocalDate();
    return LocalDate.parse(value.toString());
  }

  private String schemaUri(String relative) {
    return baseUri + "/" + relative.replace(".schema.json", ".json");
  }

  private static int compareVersion(String a, String b) {
    String[] x = a.split("\\.");
    String[] y = b.split("\\.");
    for (int i = 0; i < 3; i++) {
      int compared = Integer.compare(Integer.parseInt(x[i]), Integer.parseInt(y[i]));
      if (compared != 0) return compared;
    }
    return 0;
  }

  private static PrivacyPolicy privacyPolicy(JsonNode schema) {
    JsonNode consentNode = schema.get("x-oae-consent");
    List<String> consentCategories =
        consentNode != null && consentNode.isString() ? List.of(consentNode.asString()) : List.of();
    List<String> directProperties = new ArrayList<>();
    JsonNode props = schema.path("properties").path("properties").path("properties");
    if (props.isObject()) {
      props
          .properties()
          .forEach(entry -> {
            JsonNode def = entry.getValue();
            if (def.isObject() && "direct".equals(def.path("x-oae-pii").asString(""))) {
              directProperties.add(entry.getKey());
            }
          });
    }
    return new PrivacyPolicy(consentCategories, List.copyOf(directProperties));
  }

  record Entry(Schema schema, String uri) {}

  record PrivacyPolicy(List<String> consentCategories, List<String> directProperties) {
    static final PrivacyPolicy NONE = new PrivacyPolicy(List.of(), List.of());
  }

  record Version(
      int major,
      String number,
      String status,
      LocalDate sunset,
      Schema schema,
      String uri,
      PrivacyPolicy privacy) {}

  record Result(boolean valid, boolean matched, Version version, List<Error> errors) {}
}
