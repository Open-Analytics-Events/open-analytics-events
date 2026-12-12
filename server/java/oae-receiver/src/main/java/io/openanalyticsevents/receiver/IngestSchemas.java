package io.openanalyticsevents.receiver;

import com.networknt.schema.Schema;
import com.networknt.schema.SchemaRegistry;
import com.networknt.schema.SpecificationVersion;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

final class IngestSchemas {
  private final SchemaRegistry factory;

  IngestSchemas() {
    try {
      Map<String, String> schemas = new HashMap<>();
      for (String call :
          List.of(
              "common",
              "context",
              "identify",
              "track",
              "page",
              "screen",
              "group",
              "alias",
              "batch")) {
        try (var input =
            IngestSchemas.class.getResourceAsStream("/ingest/" + call + ".schema.json")) {
          if (input == null)
            throw new IllegalStateException("Missing bundled ingest schema: " + call);
          var node = (ObjectNode) mapper().readTree(input);
          node.put("$id", "https://oae.local/ingest/" + call + ".schema.json");
          schemas.put("https://oae.local/ingest/" + call + ".schema.json", node.toString());
        }
      }
      factory =
          SchemaRegistry.withDefaultDialect(
              SpecificationVersion.DRAFT_2020_12,
              builder ->
                  builder
                      .schemas(schemas)
                      .schemaRegistryConfig(
                          com.networknt.schema.SchemaRegistryConfig.builder()
                              .formatAssertionsEnabled(true)
                              .build()));
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  Schema load(String call) {
    return factory.getSchema(
        com.networknt.schema.SchemaLocation.of(
            "https://oae.local/ingest/" + call + ".schema.json"));
  }

  /** Keeps numbers exact ({@code CE-numbers}) and refuses anything after the JSON value. */
  static JsonMapper mapper() {
    return JsonMapper.builder()
        .enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
        .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
        .build();
  }
}
