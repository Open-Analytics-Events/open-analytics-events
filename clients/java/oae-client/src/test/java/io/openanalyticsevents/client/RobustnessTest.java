package io.openanalyticsevents.client;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import io.openanalyticsevents.client.core.Client;
import io.openanalyticsevents.client.core.ClientOptions;
import io.openanalyticsevents.client.core.HttpJsonTransport;
import io.openanalyticsevents.client.core.HttpRequest;
import io.openanalyticsevents.client.core.HttpResponse;
import io.openanalyticsevents.client.core.HttpSend;
import io.openanalyticsevents.client.core.Report;
import io.openanalyticsevents.model.Context;
import io.openanalyticsevents.model.Track;
import java.net.URI;
import java.time.Instant;
import java.util.AbstractMap;
import java.util.ArrayList;
import java.util.ConcurrentModificationException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;

class RobustnessTest {
  private final List<Report> reports = new ArrayList<>();
  private final List<HttpRequest> requests = new ArrayList<>();

  private static final HttpSend NEVER = request -> new CompletableFuture<>();

  private Client client(HttpSend http, Consumer<ClientOptions> configure) {
    ClientOptions options =
        new ClientOptions(new HttpJsonTransport(new JacksonJsonCodec(), http, "key"))
            .onReport(reports::add);
    configure.accept(options);
    return new Client(options);
  }

  private HttpSend ok() {
    return request -> {
      requests.add(request);
      return CompletableFuture.completedFuture(new HttpResponse(200));
    };
  }

  private static Track event() {
    return new Track().userId("u").event("e");
  }

  private List<String> codes() {
    return reports.stream().map(Report::code).toList();
  }

  @Test
  void aMapInsideACallThatFailsToReadIsInvalidAndNotThrown() {
    Map<String, Object> broken =
        new AbstractMap<>() {
          @Override
          public Set<Entry<String, Object>> entrySet() {
            throw new ConcurrentModificationException();
          }
        };
    Client client = client(ok(), options -> {});
    assertDoesNotThrow(() -> client.track(event().properties(broken)));
    assertEquals(List.of("invalid"), codes());
  }

  @Test
  void veryDeepNestingIsInvalidAndNotThrown() {
    Map<String, Object> deep = new HashMap<>();
    for (int i = 0; i < 100_000; i++) deep = new HashMap<>(Map.of("next", deep));
    Client client = client(ok(), options -> {});
    Map<String, Object> nesting = deep;
    assertDoesNotThrow(() -> client.track(event().properties(nesting)));
    assertEquals(List.of("invalid"), codes());
  }

  @Test
  void nullFieldsAreAbsentAndValuesAreCopiedAtTheCall() {
    int[] numbers = {1};
    StringBuilder text = new StringBuilder("before");
    Client client = client(ok(), options -> options.anonymousId("visitor"));
    client.track(
        event()
            .anonymousId((String) null)
            .timestamp(Instant.parse("2026-01-02T03:04:05.123456Z"))
            .properties(Map.of("numbers", numbers, "text", text)));
    numbers[0] = 2;
    text.append(" after");
    client.flush();
    String body = requests.get(0).body();
    assertEquals(true, body.contains("\"anonymousId\":\"visitor\""), body);
    assertEquals(true, body.contains("\"timestamp\":\"2026-01-02T03:04:05.123Z\""), body);
    assertEquals(true, body.contains("\"numbers\":[1]"), body);
    assertEquals(true, body.contains("\"text\":\"before\""), body);
  }

  @Test
  void callsMadeFromAReportCallbackKeepOrderAndAreReportedOnce() {
    List<String> seen = new ArrayList<>();
    Client[] client = new Client[1];
    client[0] =
        client(
            ok(),
            options ->
                options
                    .maxBatchSize(1)
                    .onReport(report -> {
                      seen.add(report.messageId());
                      if (seen.size() < 5_000) client[0].track(event());
                    }));
    client[0].track(event());
    assertEquals(5_000, seen.size());
    assertEquals(5_000, Set.copyOf(seen).size());
  }

  @Test
  void aLongQueueWithImmediateAnswersDoesNotOverflowTheStack() {
    List<CompletableFuture<HttpResponse>> first = new ArrayList<>();
    HttpSend http =
        request -> {
          if (!first.isEmpty()) return CompletableFuture.completedFuture(new HttpResponse(200));
          first.add(new CompletableFuture<>());
          return first.get(0);
        };
    Client client = client(http, options -> options.maxBatchSize(1).maxQueueSize(20_000));
    for (int i = 0; i < 20_000; i++) client.track(event());
    first.get(0).complete(new HttpResponse(200));
    assertEquals(20_000, reports.size());
  }

  @Test
  void reportsAreMadeWithoutHoldingTheQueueLock() {
    Client[] client = new Client[1];
    boolean[] blocked = {false};
    boolean[] finished = {false};
    client[0] =
        client(
            NEVER,
            options ->
                options
                    .maxQueueSize(1)
                    .maxBatchSize(100)
                    .onReport(report -> {
                      if (blocked[0]) return;
                      blocked[0] = true;
                      CompletableFuture.runAsync(() -> client[0].track(event()))
                          .orTimeout(2, TimeUnit.SECONDS)
                          .join();
                      finished[0] = true;
                    }));
    client[0].track(event());
    client[0].track(event());
    assertEquals(true, finished[0], "another thread could not make a call during a report");
  }

  @Test
  void aSenderThatReturnsNothingIsRetriedLikeANetworkError() {
    Client client = client(request -> null, options -> options.maxRetries(0));
    assertDoesNotThrow(() -> client.track(event()));
    client.flush();
    assertEquals(List.of("retries_exhausted"), codes());
  }

  @Test
  void impossibleOptionsAreRefusedWhenSet() {
    ClientOptions options = new ClientOptions(null);
    assertThrows(IllegalArgumentException.class, () -> options.maxBatchSize(0));
    assertThrows(IllegalArgumentException.class, () -> options.maxQueueSize(0));
    assertThrows(IllegalArgumentException.class, () -> options.maxRetries(-1));
    assertThrows(IllegalArgumentException.class, () -> options.closeTimeoutMs(-1));
  }

  @Test
  void anAddressThatCannotBeSentToIsRefusedWhenTheClientIsMade() {
    assertThrows(
        IllegalArgumentException.class, () -> new OaeClient(URI.create("collect.example"), "k"));
  }

  @Test
  void sessionAndTraceContextAreReadAtEachCall() {
    String[] current = {"session-1", "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"};
    Client client =
        client(
            ok(),
            options ->
                options.sessionId(() -> current[0]).traceparent(() -> current[1]).maxBatchSize(10));
    client.track(event());
    current[0] = "session-2";
    current[1] = null;
    client.track(event());
    current[0] = "";
    client.track(event().context(new Context().traceparent("from-the-call")));
    client.flush();
    Map<?, ?> body = (Map<?, ?>) new JacksonJsonCodec().fromJson(requests.get(0).body());
    List<Map<?, ?>> contexts = new ArrayList<>();
    for (Object message : (List<?>) body.get("batch")) {
      contexts.add((Map<?, ?>) ((Map<?, ?>) message).get("context"));
    }
    assertEquals("session-1", contexts.get(0).get("sessionId"));
    assertEquals(
        "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
        contexts.get(0).get("traceparent"));
    assertEquals("session-2", contexts.get(1).get("sessionId"));
    assertEquals(false, contexts.get(1).containsKey("traceparent"));
    assertEquals(false, contexts.get(2).containsKey("sessionId"));
    assertEquals("from-the-call", contexts.get(2).get("traceparent"));
  }

  @Test
  void aProviderThatThrowsLeavesItsValueOut() {
    Client client =
        client(
            ok(),
            options ->
                options
                    .sessionId(() -> {
                      throw new IllegalStateException();
                    })
                    .traceparent(() -> {
                      throw new IllegalStateException();
                    }));
    assertDoesNotThrow(() -> client.track(event()));
    client.flush();
    assertEquals(List.of("delivered"), codes());
    assertEquals(false, requests.get(0).body().contains("sessionId"));
  }
}
