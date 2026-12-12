package io.openanalyticsevents.client;

import io.openanalyticsevents.client.core.JsonCodec;
import tools.jackson.databind.ObjectMapper;

/** The default JSON codec, backed by Jackson 3. */
public final class JacksonJsonCodec implements JsonCodec {
  private final ObjectMapper mapper;

  public JacksonJsonCodec() {
    this(new ObjectMapper());
  }

  public JacksonJsonCodec(ObjectMapper mapper) {
    this.mapper = mapper;
  }

  @Override
  public String toJson(Object value) {
    return mapper.writeValueAsString(value);
  }

  @Override
  public Object fromJson(String value) {
    return mapper.readValue(value, Object.class);
  }
}
