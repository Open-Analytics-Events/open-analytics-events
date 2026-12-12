package io.openanalyticsevents.client.core;

import java.util.concurrent.CompletionStage;

/** Performs one HTTP request; an exceptional result is a network failure. */
@FunctionalInterface
public interface HttpSend {
  CompletionStage<HttpResponse> send(HttpRequest request);
}
