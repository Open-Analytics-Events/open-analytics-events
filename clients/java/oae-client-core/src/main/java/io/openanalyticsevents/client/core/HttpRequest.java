package io.openanalyticsevents.client.core;

import java.util.Map;

/** An HTTP/JSON batch request, independent of the HTTP implementation. */
public record HttpRequest(String method, String path, Map<String, String> headers, String body) {}
