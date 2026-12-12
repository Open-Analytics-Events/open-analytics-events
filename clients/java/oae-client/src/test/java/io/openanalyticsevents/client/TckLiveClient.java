package io.openanalyticsevents.client;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;

import io.openanalyticsevents.client.core.Report;
import io.openanalyticsevents.model.Alias;
import io.openanalyticsevents.model.Group;
import io.openanalyticsevents.model.Identify;
import io.openanalyticsevents.model.Page;
import io.openanalyticsevents.model.Screen;
import io.openanalyticsevents.model.Track;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** Invoked by the testkit, which starts and checks the receiving endpoints. */
class TckLiveClient {
  @ParameterizedTest
  @ValueSource(strings = {"plain", "retry"})
  void sendEveryCall(String mode) {
    String endpoint = System.getProperty("oae.tck." + mode);
    assertNotNull(endpoint, "missing testkit URL for " + mode);
    List<Report> reports = new ArrayList<>();
    try (OaeClient client =
        OaeClient.builder(URI.create(endpoint), "tck_write_key")
            .options(options -> options.flushIntervalMs(60_000).onReport(reports::add))
            .build()) {
      client.identify(new Identify().userId("example-user"));
      client.track(new Track().userId("example-user").event("Example Event"));
      client.page(new Page().userId("example-user").name("Example Page"));
      client.screen(new Screen().userId("example-user").name("Example Screen"));
      client.group(new Group().userId("example-user").groupId("example-group"));
      client.alias(new Alias().userId("example-user").previousId("example-anonymous"));
      client.flush().toCompletableFuture().join();
    }
    assertEquals(6, reports.size());
    assertEquals(6, reports.stream().map(Report::messageId).distinct().count());
    assertEquals(6, reports.stream().filter(report -> report.code().equals("delivered")).count());
  }
}
