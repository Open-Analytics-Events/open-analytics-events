package io.openanalyticsevents.client;

import static org.junit.jupiter.api.Assertions.assertEquals;

import io.openanalyticsevents.client.core.Client;
import io.openanalyticsevents.client.core.Report;
import io.openanalyticsevents.client.core.Sources;
import io.openanalyticsevents.model.CallType;
import io.openanalyticsevents.model.Calls;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;

class TckAdapterTest {
  @Test
  void runsSampleCaseAndReportsResult() {
    List<Report> reports = new ArrayList<>();
    List<Map<String, Object>> requests = new ArrayList<>();
    Sources sources =
        new Sources(
            () -> 0,
            () -> "message-1",
            () -> 0.5,
            (delay, task) -> {
              task.run();
              return () -> {};
            });
    Client client =
        TckAdapter.createClient(
            Map.of("writeKey", "tck_write_key", "anonymousId", "visitor-1", "maxBatchSize", 1),
            sources,
            request -> {
              requests.add(Map.of("path", request.path(), "body", request.body()));
              return CompletableFuture.completedFuture(Map.of("status", 200));
            },
            reports::add);
    client.call(Calls.of(CallType.TRACK, Map.of("event", "sample")));
    client.closeAsync().toCompletableFuture().join();
    assertEquals("/v1/batch", requests.get(0).get("path"));
    assertEquals("delivered", reports.get(0).code());
    assertEquals("message-1", reports.get(0).messageId());
  }
}
