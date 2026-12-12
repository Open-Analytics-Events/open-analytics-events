package io.openanalyticsevents.client;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.openanalyticsevents.client.core.Client;
import io.openanalyticsevents.client.core.ClientOptions;
import io.openanalyticsevents.client.core.HttpJsonTransport;
import io.openanalyticsevents.client.core.HttpRequest;
import io.openanalyticsevents.client.core.HttpResponse;
import io.openanalyticsevents.client.core.Report;
import io.openanalyticsevents.client.core.Sources;
import io.openanalyticsevents.model.CallType;
import io.openanalyticsevents.model.Calls;
import io.openanalyticsevents.model.Track;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;

class ClientCasesTest {
  private static final JacksonJsonCodec JSON = new JacksonJsonCodec();
  private static final Path TCK = Path.of("../../../spec/tck").toAbsolutePath().normalize();
  private static final List<String> CALLS =
      List.of("identify", "track", "page", "screen", "group", "alias");

  @TestFactory
  Stream<DynamicTest> tckClientCases() throws IOException {
    try (Stream<Path> paths = Files.list(TCK.resolve("client/cases"))) {
      String version = (String) read(TCK.resolve("tck.json")).get("tckVersion");
      return paths
          .filter(path -> path.toString().endsWith(".json"))
          .sorted()
          .map(path -> {
            Map<String, Object> testCase = read(path);
            String label = "TCK " + version + " java " + testCase.get("id");
            return DynamicTest.dynamicTest(
                label,
                () -> {
                  try {
                    runCase(testCase);
                  } catch (AssertionError | RuntimeException error) {
                    throw new AssertionError(label + ": " + error.getMessage(), error);
                  }
                  if (Boolean.getBoolean("oae.tck.report")) System.out.println("PASS " + label);
                });
          })
          .toList()
          .stream();
    }
  }

  private void runCase(Map<String, Object> testCase) {
    Virtual virtual = new Virtual(testCase);
    Map<String, Object> config = new LinkedHashMap<>(object(testCase.get("config")));
    Map<String, Object> defaults = object(read(TCK.resolve("tck.json")).get("defaults"));
    String writeKey = (String) config.getOrDefault("writeKey", defaults.get("writeKey"));
    virtual.writeKey = writeKey;
    config.putIfAbsent("anonymousId", defaults.get("anonymousId"));
    config.putIfAbsent("sessionId", defaults.get("sessionId"));
    Client client =
        TckAdapter.createClient(
            config,
            virtual.sources(testCase),
            virtual::send,
            report -> {
              virtual.reports.add(report);
              virtual.reportTimes.add(virtual.now - virtual.start);
            });
    List<CompletableFuture<Void>> flushes = new ArrayList<>();
    CompletableFuture<Void> closed = null;
    for (Map<String, Object> step : virtual.steps(testCase)) {
      String call = CALLS.stream().filter(step::containsKey).findFirst().orElse(null);
      if (call != null) invoke(client, call, object(step.get(call)));
      else if (step.containsKey("advanceMs"))
        virtual.advance(((Number) step.get("advanceMs")).longValue());
      else if (step.containsKey("respond")) virtual.respond(object(step.get("respond")));
      else if (step.containsKey("flush")) flushes.add(client.flush().toCompletableFuture());
      else if (step.containsKey("close")) {
        closed = client.closeAsync().toCompletableFuture();
        while (!closed.isDone()
            && virtual.waiting.isEmpty()
            && virtual.next(Long.MAX_VALUE) != null) {
          virtual.run(virtual.next(Long.MAX_VALUE));
        }
      }
    }
    if (closed != null)
      assertTrue(closed.isDone() && !closed.isCompletedExceptionally(), "close completion");
    for (var flush : flushes)
      assertTrue(flush.isDone() && !flush.isCompletedExceptionally(), "flush completion");
    assertTrue(virtual.tasks.isEmpty(), "pending timers");
    assertTrue(virtual.waiting.isEmpty(), "pending responses");
    Map<String, Object> expected = object(testCase.get("expect"));
    List<Map<String, Object>> expectedRequests = maps(expected.get("requests"));
    assertEquals(expectedRequests.size(), virtual.requests.size(), "request count");
    for (int i = 0; i < expectedRequests.size(); i++) {
      Map<String, Object> expectedRequest = expectedRequests.get(i);
      Map<String, Object> actual = virtual.requests.get(i);
      assertEquals(without(expectedRequest, "body"), without(actual, "body"), "request metadata");
      Map<String, Object> expectedBody = object(expectedRequest.get("body"));
      Map<String, Object> actualBody = object(actual.get("body"));
      assertEquals(
          without(expectedBody, "batch"), without(actualBody, "batch"), "request envelope");
      List<Map<String, Object>> expectedMessages = maps(expectedBody.get("batch"));
      List<Map<String, Object>> actualMessages = maps(actualBody.get("batch"));
      assertEquals(expectedMessages.size(), actualMessages.size(), "batch size");
      for (int j = 0; j < expectedMessages.size(); j++) {
        Map<String, Object> expectedMessage = expectedMessages.get(j);
        Map<String, Object> actualMessage = actualMessages.get(j);
        assertEquals(
            without(expectedMessage, "context"),
            without(actualMessage, "context"),
            "message fields");
        if (expectedMessage.containsKey("context")) {
          assertContext(
              object(expectedMessage.get("context")), object(actualMessage.get("context")));
        } else if (actualMessage.containsKey("context")) {
          assertTrue(actualMessage.get("context") instanceof Map<?, ?>, "message context");
        }
      }
    }
    List<Map<String, Object>> expectedReports = maps(expected.get("reports"));
    assertEquals(expectedReports.size(), virtual.reports.size(), "reports " + virtual.reports);
    for (int i = 0; i < expectedReports.size(); i++) {
      Map<String, Object> expectedReport = expectedReports.get(i);
      Report actual = virtual.reports.get(i);
      assertEquals(((Number) expectedReport.get("atMs")).intValue(), actualAt(virtual, i));
      assertEquals(expectedReport.get("code"), actual.code());
      assertEquals(expectedReport.get("messageId"), actual.messageId());
    }
    List<String> delivered =
        virtual.reports.stream()
            .filter(report -> report.code().equals("delivered"))
            .map(Report::messageId)
            .toList();
    assertEquals(delivered, virtual.accepted, "accepted message IDs and delivered reports");
    assertEquals(
        virtual.accepted.size(),
        new HashSet<>(virtual.accepted).size(),
        "each accepted message arrives once");
    assertEquals(List.of(), virtual.changedRetries, "retried request must stay identical");
  }

  private static Map<String, Object> without(Map<String, Object> fields, String key) {
    Map<String, Object> copy = new LinkedHashMap<>(fields);
    copy.remove(key);
    return copy;
  }

  private static int actualAt(Virtual virtual, int index) {
    return virtual.reportTimes.get(index).intValue();
  }

  private static void assertContext(Map<String, Object> expected, Map<String, Object> actual) {
    for (Map.Entry<String, Object> entry : expected.entrySet()) {
      assertEquals(entry.getValue(), actual.get(entry.getKey()), entry.getKey());
    }
  }

  @Test
  void concurrentProducersLoseAndDuplicateNothing() throws Exception {
    AtomicInteger ids = new AtomicInteger();
    AtomicInteger sent = new AtomicInteger();
    List<Report> reports = new ArrayList<>();
    HttpJsonTransport transport =
        new HttpJsonTransport(
            JSON,
            request -> {
              sent.addAndGet(
                  maps(((Map<String, Object>) JSON.fromJson(request.body())).get("batch")).size());
              return CompletableFuture.completedFuture(new HttpResponse(200));
            },
            "test");
    ClientOptions options =
        new ClientOptions(transport)
            .maxBatchSize(1)
            .maxQueueSize(10_000)
            .onReport(report -> {
              synchronized (reports) {
                reports.add(report);
              }
            });
    options.sources(
        new Sources(
            System::currentTimeMillis,
            () -> "id-" + ids.getAndIncrement(),
            () -> 0.5,
            (delay, task) -> () -> {}));
    Client client = new Client(options);
    int threads = 8;
    int calls = 500;
    ExecutorService pool = Executors.newFixedThreadPool(threads);
    CountDownLatch start = new CountDownLatch(1);
    for (int i = 0; i < threads; i++) {
      int producer = i;
      pool.submit(() -> {
        start.await();
        for (int j = 0; j < calls; j++) {
          client.track(new Track().userId("u").event(producer + "-" + j));
        }
        return null;
      });
    }
    start.countDown();
    pool.shutdown();
    assertTrue(pool.awaitTermination(30, TimeUnit.SECONDS));
    client.close();
    assertEquals(threads * calls, sent.get());
    assertEquals(threads * calls, reports.size());
    assertEquals(threads * calls, reports.stream().map(Report::messageId).distinct().count());
    assertTrue(reports.stream().allMatch(report -> report.code().equals("delivered")));
  }

  private static void apply(ClientOptions options, Map<String, Object> config) {
    if (config.get("maxBatchSize") instanceof Number n) options.maxBatchSize(n.intValue());
    if (config.get("flushIntervalMs") instanceof Number n) options.flushIntervalMs(n.longValue());
    if (config.get("maxQueueSize") instanceof Number n) options.maxQueueSize(n.intValue());
    if (config.get("maxMessageBytes") instanceof Number n) options.maxMessageBytes(n.intValue());
    if (config.get("maxRequestBytes") instanceof Number n) options.maxRequestBytes(n.intValue());
    if (config.get("maxRetries") instanceof Number n) options.maxRetries(n.intValue());
    if (config.get("retryBaseDelayMs") instanceof Number n) options.retryBaseDelayMs(n.longValue());
    if (config.get("retryMaxDelayMs") instanceof Number n) options.retryMaxDelayMs(n.longValue());
    if (config.get("closeTimeoutMs") instanceof Number n) options.closeTimeoutMs(n.longValue());
  }

  private static void invoke(Client client, String call, Map<String, Object> fields) {
    // The case gives the fields of a call; the model builds the typed call from them.
    client.call(Calls.of(CallType.valueOf(call.toUpperCase()), fields));
  }

  private static final class Virtual {
    private long now;
    private final long start;
    private String writeKey;
    private final List<Task> tasks = new ArrayList<>();
    private final List<Attempt> waiting = new ArrayList<>();
    private final List<Map<String, Object>> requests = new ArrayList<>();
    private final List<Report> reports = new ArrayList<>();
    private final List<Long> reportTimes = new ArrayList<>();
    private final Map<String, HttpRequest> attempted = new HashMap<>();
    private final List<String> changedRetries = new ArrayList<>();
    private final List<String> accepted = new ArrayList<>();

    private Virtual(Map<String, Object> testCase) {
      start = Instant.parse((String) testCase.get("start")).toEpochMilli();
      now = start;
    }

    private Sources sources(Map<String, Object> testCase) {
      List<String> ids = new ArrayList<>();
      for (Object id : (List<Object>) testCase.get("ids")) ids.add((String) id);
      List<Double> random = new ArrayList<>();
      Object values = testCase.getOrDefault("random", List.of(0.5));
      for (Object value : (List<Object>) values) random.add(((Number) value).doubleValue());
      return new Sources(
          () -> now,
          () -> ids.remove(0),
          () -> random.size() > 1 ? random.remove(0) : random.get(0),
          (delay, task) -> {
            Task scheduled = new Task(now + delay, task);
            tasks.add(scheduled);
            return () -> tasks.remove(scheduled);
          });
    }

    private CompletableFuture<Map<String, Object>> send(HttpRequest request) {
      Map<String, Object> body = object(JSON.fromJson(request.body()));
      String basic =
          "Basic "
              + Base64.getEncoder()
                  .encodeToString((writeKey + ":").getBytes(StandardCharsets.UTF_8));
      String auth =
          request.headers().get("Authorization") == null && writeKey.equals(body.get("writeKey"))
              ? "body"
              : basic.equals(request.headers().get("Authorization"))
                      && !body.containsKey("writeKey")
                  ? "basic"
                  : "wrong";
      requests.add(
          new LinkedHashMap<>(
              Map.of(
                  "atMs",
                  (int) (now - start),
                  "method",
                  request.method(),
                  "path",
                  request.path(),
                  "auth",
                  auth,
                  "contentType",
                  request.headers().get("Content-Type"),
                  "body",
                  body)));
      CompletableFuture<Map<String, Object>> result = new CompletableFuture<>();
      List<Map<String, Object>> batch = maps(body.get("batch"));
      List<String> ids = batch.stream().map(message -> (String) message.get("messageId")).toList();
      for (String id : ids) {
        HttpRequest first = attempted.putIfAbsent(id, request);
        if (first != null && !first.equals(request)) changedRetries.add(id);
      }
      waiting.add(new Attempt(ids, result));
      return result;
    }

    private void respond(Map<String, Object> answer) {
      assertTrue(!waiting.isEmpty(), "respond without a request");
      Attempt pending = waiting.remove(0);
      if (Integer.valueOf(200).equals(answer.get("status"))) {
        Set<Integer> rejected = new HashSet<>();
        if (answer.get("body") instanceof Map<?, ?> body && body.get("rejected") != null) {
          for (var item : maps(body.get("rejected")))
            rejected.add(((Number) item.get("index")).intValue());
        }
        for (int index = 0; index < pending.ids.size(); index++) {
          if (!rejected.contains(index)) accepted.add(pending.ids.get(index));
        }
      }
      pending.answer.complete(answer);
    }

    private void advance(long amount) {
      long end = now + amount;
      Task next;
      while ((next = next(end)) != null) run(next);
      now = end;
    }

    private Task next(long end) {
      return tasks.stream()
          .filter(task -> task.at <= end)
          .min(Comparator.comparingLong(task -> task.at))
          .orElse(null);
    }

    private void run(Task task) {
      tasks.remove(task);
      now = task.at;
      task.action.run();
    }

    private List<Map<String, Object>> steps(Map<String, Object> testCase) {
      return maps(testCase.get("steps"));
    }

    private record Attempt(List<String> ids, CompletableFuture<Map<String, Object>> answer) {}

    private record Task(long at, Runnable action) {}
  }

  @SuppressWarnings("unchecked")
  private static Map<String, Object> read(Path path) {
    try {
      return (Map<String, Object>) JSON.fromJson(Files.readString(path));
    } catch (IOException e) {
      throw new RuntimeException(e);
    }
  }

  @SuppressWarnings("unchecked")
  private static Map<String, Object> object(Object value) {
    return (Map<String, Object>) value;
  }

  @SuppressWarnings("unchecked")
  private static List<Map<String, Object>> maps(Object value) {
    return (List<Map<String, Object>>) value;
  }

  private static Map<String, String> stringMap(Object value) {
    if (value == null) return Map.of();
    Map<String, String> result = new HashMap<>();
    object(value).forEach((key, item) -> result.put(key, (String) item));
    return result;
  }
}
