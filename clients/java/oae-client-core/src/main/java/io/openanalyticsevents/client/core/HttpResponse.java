package io.openanalyticsevents.client.core;

import java.util.Map;

/** The part of an HTTP answer used by the binding. */
public record HttpResponse(int status, Map<String, String> headers, String body) {
  public HttpResponse(int status) {
    this(status, Map.of(), null);
  }
}
