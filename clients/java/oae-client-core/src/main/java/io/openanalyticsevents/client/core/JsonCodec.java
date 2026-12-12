package io.openanalyticsevents.client.core;

/** Encodes and decodes JSON without tying the core client to a JSON library. */
public interface JsonCodec {
  String toJson(Object value);

  Object fromJson(String value);
}
