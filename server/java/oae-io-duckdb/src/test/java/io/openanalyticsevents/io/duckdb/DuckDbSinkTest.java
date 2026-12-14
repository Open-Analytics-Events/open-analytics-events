package io.openanalyticsevents.io.duckdb;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.openanalyticsevents.io.OaeEvent;
import java.nio.file.Path;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class DuckDbSinkTest {
  @TempDir Path directory;

  @Test
  void storesEveryFieldAndAppendsToAnExistingFile() throws Exception {
    Path file = directory.resolve("events.duckdb");
    OaeEvent event = event("one", "web");
    try (var sink = DuckDbSink.builder(file).build()) {
      sink.accept(List.of(event)).toCompletableFuture().join();
    }
    try (var sink = DuckDbSink.builder(file).build()) {
      sink.accept(List.of(event("two", "web"))).toCompletableFuture().join();
    }

    try (var connection = DriverManager.getConnection("jdbc:duckdb:" + file);
        var statement = connection.createStatement();
        var row =
            statement.executeQuery(
                "SELECT specversion, id, source, type, time, dataschema, partitionkey, "
                    + "eventname, sessionid, traceparent, tracestate, datacontenttype, "
                    + "data::VARCHAR, extensions::VARCHAR FROM events WHERE id = 'one'")) {
      assertTrue(row.next());
      assertEquals("1.0", row.getString(1));
      assertEquals("one", row.getString(2));
      assertEquals("web", row.getString(3));
      assertEquals("track", row.getString(4));
      assertEquals(
          Instant.parse("2026-12-13T10:11:12.123456Z"),
          row.getObject(5, OffsetDateTime.class).toInstant());
      assertEquals("core/track/1.0.0", row.getString(6));
      assertEquals("partition", row.getString(7));
      assertEquals("Order Completed", row.getString(8));
      assertEquals("session", row.getString(9));
      assertEquals("00-0123456789abcdef0123456789abcdef-0123456789abcdef-01", row.getString(10));
      assertEquals("vendor=state", row.getString(11));
      assertEquals("application/json", row.getString(12));
      assertEquals(event.data(), row.getString(13));
      assertEquals("{\"region\":\"eu\"}", row.getString(14));
      assertFalse(row.next());
    }
    try (var connection = DriverManager.getConnection("jdbc:duckdb:" + file);
        var statement = connection.createStatement();
        var row = statement.executeQuery("SELECT count(*) FROM events")) {
      row.next();
      assertEquals(2, row.getLong(1));
    }
  }

  @Test
  void storesNullFieldsAndExactNumbers() throws Exception {
    Path file = directory.resolve("numbers.duckdb");
    var event =
        new OaeEvent(
            "number",
            "web",
            "track",
            "2026-12-13T10:11:12.123456789Z",
            null,
            null,
            null,
            null,
            null,
            null,
            "{\"large\":900719925474099312345,\"decimal\":1.234567890123456789}",
            Map.of());
    try (var sink = DuckDbSink.builder(file).build()) {
      sink.accept(List.of(event)).toCompletableFuture().join();
    }
    try (var connection = DriverManager.getConnection("jdbc:duckdb:" + file);
        var statement = connection.createStatement();
        var row = statement.executeQuery("SELECT data::VARCHAR, dataschema, time FROM events")) {
      row.next();
      assertEquals(event.data(), row.getString(1));
      assertNull(row.getString(2));
      assertEquals(
          Instant.parse("2026-12-13T10:11:12.123456Z"),
          row.getObject(3, OffsetDateTime.class).toInstant());
    }
  }

  @Test
  void acceptsConcurrentCallsAndDeduplicatesOnlyWithinOneSource() throws Exception {
    Path file = directory.resolve("concurrent.duckdb");
    int threads = 8;
    int perThread = 125;
    var pool = Executors.newFixedThreadPool(threads);
    try (var sink = DuckDbSink.builder(file).flushCount(1000).build()) {
      List<Callable<Void>> calls = new ArrayList<>();
      for (int thread = 0; thread < threads; thread++) {
        int current = thread;
        calls.add(() -> {
          List<OaeEvent> batch = new ArrayList<>();
          for (int i = 0; i < perThread; i++) {
            batch.add(event(current + "-" + i, "web"));
          }
          sink.accept(batch).toCompletableFuture().join();
          return null;
        });
      }
      for (var call : pool.invokeAll(calls)) {
        call.get();
      }
      sink.accept(List.of(event("repeat", "web"), event("repeat", "web"), event("repeat", "ios")))
          .toCompletableFuture()
          .join();
    } finally {
      pool.shutdownNow();
    }
    try (var connection = DriverManager.getConnection("jdbc:duckdb:" + file);
        var statement = connection.createStatement()) {
      try (var row = statement.executeQuery("SELECT count(*) FROM events")) {
        row.next();
        assertEquals(1003, row.getLong(1));
      }
      try (var row =
          statement.executeQuery("SELECT count(*) FROM events_deduplicated WHERE id = 'repeat'")) {
        row.next();
        assertEquals(2, row.getLong(1));
      }
    }
  }

  @Test
  void writesOnTheTimeLimit() throws Exception {
    Path file = directory.resolve("time.duckdb");
    try (var sink = DuckDbSink.builder(file).flushInterval(Duration.ofMillis(50)).build()) {
      sink.accept(List.of(event("timer", "web"))).toCompletableFuture().join();
      awaitCount(file, 1);
    }
  }

  @Test
  void writesOnTheCountLimit() throws Exception {
    Path file = directory.resolve("count.duckdb");
    try (var sink =
        DuckDbSink.builder(file).flushInterval(Duration.ofHours(1)).flushCount(2).build()) {
      sink.accept(List.of(event("one", "web"))).toCompletableFuture().join();
      Thread.sleep(100);
      assertEquals(0, count(file));
      sink.accept(List.of(event("two", "web"))).toCompletableFuture().join();
      awaitCount(file, 2);
    }
  }

  @Test
  void writesOnClose() throws Exception {
    Path file = directory.resolve("close.duckdb");
    var sink = DuckDbSink.builder(file).flushInterval(Duration.ofHours(1)).build();
    sink.accept(List.of(event("one", "web"))).toCompletableFuture().join();
    sink.close();
    assertEquals(1, count(file));
    assertTrue(
        sink.accept(List.of(event("late", "web")))
            .toCompletableFuture()
            .isCompletedExceptionally());
  }

  @Test
  void fullBufferFailsUntilEventsAreWritten() throws Exception {
    Path file = directory.resolve("bounded.duckdb");
    var writing = new CountDownLatch(1);
    var release = new CountDownLatch(1);
    try (var sink =
        DuckDbSink.builder(file)
            .bufferCapacity(2)
            .flushCount(1)
            .beforeCommit(() -> {
              writing.countDown();
              await(release);
            })
            .build()) {
      sink.accept(List.of(event("first", "web"))).toCompletableFuture().join();
      await(writing);
      // The event being written still takes room.
      sink.accept(List.of(event("second", "web"))).toCompletableFuture().join();
      assertTrue(
          sink.accept(List.of(event("third", "web")))
              .toCompletableFuture()
              .isCompletedExceptionally());
      release.countDown();
      awaitCount(file, 2);
      sink.accept(List.of(event("third", "web"))).toCompletableFuture().join();
    }
    assertEquals(3, count(file));
  }

  @Test
  void failedFlushKeepsItsEventsAndWritesThemOnce() throws Exception {
    Path file = directory.resolve("retry.duckdb");
    AtomicInteger attempts = new AtomicInteger();
    try (var sink =
        DuckDbSink.builder(file)
            .flushInterval(Duration.ofMillis(10))
            .beforeCommit(() -> {
              if (attempts.incrementAndGet() == 1) {
                throw new IllegalStateException("made-up commit failure");
              }
            })
            .build()) {
      sink.accept(List.of(event("retried", "web"))).toCompletableFuture().join();
      awaitCount(file, 1);
    }
    assertEquals(2, attempts.get());
    assertEquals(1, count(file));
  }

  @Test
  void closeReportsEventsThatCannotBeWritten() throws Exception {
    Path file = directory.resolve("broken.duckdb");
    var sink =
        DuckDbSink.builder(file)
            .beforeCommit(() -> {
              throw new IllegalStateException("made-up commit failure");
            })
            .build();
    sink.accept(List.of(event("stuck", "web"))).toCompletableFuture().join();

    var failure =
        assertTimeoutPreemptively(
            Duration.ofSeconds(10), () -> assertThrows(SQLException.class, sink::close));

    assertEquals("DuckDB sink closed with 1 events unwritten", failure.getMessage());
    assertEquals(0, count(file));
  }

  @Test
  void refusesAnEventWithoutAReadableTime() throws Exception {
    Path file = directory.resolve("time-check.duckdb");
    var bad =
        new OaeEvent(
            "bad", "web", "track", "yesterday", null, null, null, null, null, null, "{}", Map.of());
    try (var sink = DuckDbSink.builder(file).build()) {
      assertTrue(
          sink.accept(List.of(event("good", "web"), bad))
              .toCompletableFuture()
              .isCompletedExceptionally());
      sink.accept(List.of(event("after", "web"))).toCompletableFuture().join();
    }
    assertEquals(1, count(file));
  }

  @Test
  void needsNoDownloadedExtension() throws Exception {
    Path file = directory.resolve("offline.duckdb");
    try (var sink = DuckDbSink.builder(file).build()) {
      sink.accept(List.of(event("one", "web"))).toCompletableFuture().join();
    }
    try (var connection = DriverManager.getConnection("jdbc:duckdb:" + file);
        var statement = connection.createStatement();
        var row =
            statement.executeQuery(
                "SELECT count(*) FROM duckdb_extensions() "
                    + "WHERE loaded AND install_mode <> 'STATICALLY_LINKED'")) {
      row.next();
      assertEquals(0, row.getLong(1));
    }
  }

  @Test
  void queriesStoredRowsWithParametersAndChangesNothing() throws Exception {
    Path file = directory.resolve("query.duckdb");
    try (var sink = DuckDbSink.builder(file).flushInterval(Duration.ofMillis(10)).build()) {
      sink.accept(List.of(event("one", "web"), event("two", "ios"))).toCompletableFuture().join();
      awaitIds(sink, "one", "two");

      assertEquals(
          List.of("two"),
          sink.query("SELECT id FROM events WHERE source = ?", row -> row.getString(1), "ios"));
      assertThrows(
          SQLException.class, () -> sink.query("DELETE FROM events", row -> row.getString(1)));
      assertEquals(List.of("one", "two"), ids(sink));
    }
  }

  @Test
  void erasesAPersonWithLinkedAndBufferedEvents() throws Exception {
    Path file = directory.resolve("erase.duckdb");
    try (var sink = DuckDbSink.builder(file).flushInterval(Duration.ofHours(1)).build()) {
      sink.accept(
              List.of(
                  data("before-sign-in", "{\"anonymousId\":\"a1\"}"),
                  data("identify", "{\"userId\":\"7\",\"anonymousId\":\"a1\"}"),
                  data("alias", "{\"userId\":\"7\",\"previousId\":\"old\"}"),
                  data("older-alias", "{\"userId\":\"old\",\"previousId\":\"oldest\"}"),
                  data("by-oldest", "{\"userId\":\"oldest\"}"),
                  data("about", "{\"userId\":\"8\",\"properties\":{\"coach_id\":7}}"),
                  data("about-client", "{\"properties\":{\"client_id\":\"7\"}}"),
                  data("shared-device", "{\"userId\":\"8\",\"anonymousId\":\"a1\"}"),
                  data("other", "{\"userId\":\"8\",\"properties\":{\"order_id\":\"7\"}}"),
                  data("other-anonymous", "{\"anonymousId\":\"a2\"}")))
          .toCompletableFuture()
          .join();

      assertEquals(7, sink.erase("7", List.of("coach_id", "client_id")));

      assertEquals(List.of("other", "other-anonymous", "shared-device"), ids(sink));
      assertEquals(0, sink.erase("7", List.of()));
    }
    assertEquals(3, count(file));
  }

  @Test
  void purgesOnlyWhatIsOlderAndNotKept() throws Exception {
    Path file = directory.resolve("purge.duckdb");
    try (var sink = DuckDbSink.builder(file).build()) {
      sink.accept(
              List.of(
                  at("old", "2024-01-01T00:00:00Z"),
                  at("old-kept", "2024-01-01T00:00:00Z"),
                  at("new", "2026-01-01T00:00:00Z")))
          .toCompletableFuture()
          .join();

      assertEquals(1, sink.purge(Instant.parse("2025-01-01T00:00:00Z"), List.of("old-kept")));

      assertEquals(List.of("new", "old-kept"), ids(sink));
    }
  }

  @Test
  void deletesAndQueriesBesideTheWriterWithoutLosingOrRepeatingEvents() throws Exception {
    Path file = directory.resolve("busy.duckdb");
    var pool = Executors.newFixedThreadPool(2);
    try (var sink =
        DuckDbSink.builder(file)
            .flushCount(7)
            .flushInterval(Duration.ofMillis(1))
            .bufferCapacity(100_000)
            .build()) {
      var writing =
          pool.submit(() -> {
            for (int i = 0; i < 2000; i++) {
              sink.accept(List.of(data("kept-" + i, "{\"userId\":\"8\"}")))
                  .toCompletableFuture()
                  .join();
            }
            return null;
          });
      var deleting =
          pool.submit(() -> {
            for (int i = 0; i < 20; i++) {
              sink.erase("7", List.of());
              sink.purge(Instant.EPOCH, List.of());
              ids(sink);
            }
            return null;
          });
      writing.get(30, TimeUnit.SECONDS);
      deleting.get(30, TimeUnit.SECONDS);
    } finally {
      pool.shutdownNow();
    }
    assertEquals(2000, count(file));
  }

  @Test
  void limitsTheMemoryOfTheDatabaseWhenAsked() throws Exception {
    Path file = directory.resolve("limit.duckdb");
    try (var sink = DuckDbSink.builder(file).memoryLimit(256L * 1024 * 1024).build()) {
      assertEquals(
          List.of("256.0 MiB"),
          sink.query("SELECT current_setting('memory_limit')", row -> row.getString(1)));
    }
    var invalid = DuckDbSink.builder(file).memoryLimit(0);
    assertThrows(IllegalArgumentException.class, invalid::build);
  }

  private static List<String> ids(DuckDbSink sink) throws SQLException {
    return sink.query("SELECT id FROM events ORDER BY id", row -> row.getString(1));
  }

  private static void awaitIds(DuckDbSink sink, String... expected) throws Exception {
    long deadline = System.nanoTime() + Duration.ofSeconds(5).toNanos();
    while (!ids(sink).equals(List.of(expected))) {
      if (System.nanoTime() > deadline) throw new AssertionError("events not written");
      Thread.sleep(20);
    }
  }

  private static OaeEvent data(String id, String data) {
    return new OaeEvent(
        id,
        "web",
        "track",
        "2026-12-13T10:11:12Z",
        null,
        null,
        null,
        null,
        null,
        null,
        data,
        Map.of());
  }

  private static OaeEvent at(String id, String time) {
    return new OaeEvent(
        id, "web", "track", time, null, null, null, null, null, null, "{}", Map.of());
  }

  private static void await(CountDownLatch latch) {
    try {
      assertTrue(latch.await(5, TimeUnit.SECONDS));
    } catch (InterruptedException e) {
      throw new AssertionError(e);
    }
  }

  private static long count(Path file) throws SQLException {
    try (var connection = DriverManager.getConnection("jdbc:duckdb:" + file);
        var statement = connection.createStatement();
        var row = statement.executeQuery("SELECT count(*) FROM events")) {
      row.next();
      return row.getLong(1);
    }
  }

  private static void awaitCount(Path file, long expected) throws Exception {
    long deadline = System.nanoTime() + Duration.ofSeconds(5).toNanos();
    while (count(file) != expected) {
      if (System.nanoTime() > deadline) {
        throw new AssertionError("expected " + expected + " stored events");
      }
      Thread.sleep(20);
    }
  }

  private static OaeEvent event(String id, String source) {
    return new OaeEvent(
        id,
        source,
        "track",
        "2026-12-13T10:11:12.123456Z",
        "core/track/1.0.0",
        "partition",
        "Order Completed",
        "session",
        "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01",
        "vendor=state",
        "{\"large\":900719925474099312345,\"properties\":{\"answer\":42}}",
        Map.of("region", "eu"));
  }
}
