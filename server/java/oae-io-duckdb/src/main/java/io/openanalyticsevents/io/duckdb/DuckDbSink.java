package io.openanalyticsevents.io.duckdb;

import io.openanalyticsevents.io.EventSink;
import io.openanalyticsevents.io.OaeEvent;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.DateTimeException;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;
import org.duckdb.DuckDBConnection;

/**
 * Buffers events and writes them to one DuckDB file from a single background thread.
 *
 * <p>{@link #accept} completes when the events are buffered, not when they are stored: a crash
 * loses the events that are still buffered. {@link #close} writes them.
 *
 * <p>One process uses a file at a time, so reading and deleting go through the sink too: {@link
 * #query}, {@link #erase} and {@link #purge}.
 */
public final class DuckDbSink implements EventSink, AutoCloseable {
  private static final System.Logger LOG = System.getLogger(DuckDbSink.class.getName());
  private static final long FIRST_RETRY_MILLIS = 100;
  private static final long MAX_RETRY_MILLIS = 5_000;
  private static final int ATTEMPTS_WHEN_CLOSING = 3;

  /**
   * Held while the file is written, deleted from or closed; never taken while holding {@code this}.
   */
  private final ReentrantLock files = new ReentrantLock(true);

  /** Events not yet committed, oldest first; guarded by {@code this}. */
  private final ArrayDeque<OaeEvent> buffer = new ArrayDeque<>();

  private final int flushCount;
  private final int bufferCapacity;
  private final long flushIntervalNanos;
  private final Thread writer;
  private final Connection connection;
  private final Runnable beforeCommit;
  private long bufferedSince;
  private boolean closing;

  private DuckDbSink(Builder builder) throws SQLException {
    if (builder.flushInterval.isZero() || builder.flushInterval.isNegative()) {
      throw new IllegalArgumentException("flushInterval must be positive");
    }
    if (builder.flushCount <= 0 || builder.bufferCapacity <= 0) {
      throw new IllegalArgumentException("flushCount and bufferCapacity must be positive");
    }
    if (builder.memoryLimit != null && builder.memoryLimit <= 0) {
      throw new IllegalArgumentException("memoryLimit must be positive");
    }
    flushCount = builder.flushCount;
    bufferCapacity = builder.bufferCapacity;
    flushIntervalNanos = builder.flushInterval.toNanos();
    beforeCommit = builder.beforeCommit;
    connection = DriverManager.getConnection("jdbc:duckdb:" + builder.file.toAbsolutePath());
    try (Statement statement = connection.createStatement()) {
      if (builder.memoryLimit != null) {
        statement.execute("SET GLOBAL memory_limit = '" + builder.memoryLimit + " bytes'");
      }
      statement.execute(
          "CREATE TABLE IF NOT EXISTS events ("
              + "specversion VARCHAR NOT NULL, id VARCHAR NOT NULL, source VARCHAR NOT NULL, "
              + "type VARCHAR NOT NULL, time TIMESTAMPTZ NOT NULL, dataschema VARCHAR, "
              + "partitionkey VARCHAR, eventname VARCHAR, sessionid VARCHAR, "
              + "traceparent VARCHAR, tracestate VARCHAR, datacontenttype VARCHAR NOT NULL, "
              + "data JSON, extensions JSON)");
      statement.execute(
          "CREATE VIEW IF NOT EXISTS events_deduplicated AS "
              + "SELECT * FROM events "
              + "QUALIFY row_number() OVER (PARTITION BY source, id ORDER BY time) = 1");
    } catch (SQLException | RuntimeException e) {
      connection.close();
      throw e;
    }
    writer = new Thread(this::run, "oae-duckdb-writer");
    writer.start();
  }

  public static Builder builder(Path file) {
    return new Builder(file);
  }

  @Override
  public synchronized CompletionStage<Void> accept(List<OaeEvent> events) {
    if (closing) return CompletableFuture.failedFuture(new IllegalStateException("Sink is closed"));
    if (events.size() > bufferCapacity - buffer.size()) {
      return CompletableFuture.failedFuture(
          new IllegalStateException("DuckDB event buffer is full"));
    }
    // An unreadable time would make every later write of its batch fail, so it is refused here.
    try {
      events.forEach(event -> Instant.parse(event.time()));
    } catch (DateTimeException | NullPointerException e) {
      return CompletableFuture.failedFuture(
          new IllegalArgumentException("An event has no valid time"));
    }
    if (buffer.isEmpty()) bufferedSince = System.nanoTime();
    buffer.addAll(events);
    notifyAll();
    return CompletableFuture.completedFuture(null);
  }

  private void run() {
    int failures = 0;
    long retryMillis = FIRST_RETRY_MILLIS;
    try {
      while (awaitDue()) {
        try {
          writeBatch();
          failures = 0;
          retryMillis = FIRST_RETRY_MILLIS;
        } catch (SQLException | RuntimeException e) {
          LOG.log(
              System.Logger.Level.WARNING,
              "DuckDB flush failed, {0} events stay buffered: {1}",
              buffered(),
              e.getClass().getName());
          if (isClosing() && ++failures >= ATTEMPTS_WHEN_CLOSING) return;
          pause(retryMillis);
          retryMillis = Math.min(retryMillis * 2, MAX_RETRY_MILLIS);
        }
      }
    } catch (InterruptedException e) {
      // Only the sink holds this thread, so this is a shutdown from outside: stop writing.
      Thread.currentThread().interrupt();
    }
  }

  /** Waits until a write is due; false once the sink is closing and nothing is left. */
  private synchronized boolean awaitDue() throws InterruptedException {
    while (!closing) {
      if (buffer.isEmpty()) {
        wait();
        continue;
      }
      long left = bufferedSince + flushIntervalNanos - System.nanoTime();
      if (buffer.size() >= flushCount || left <= 0) break;
      TimeUnit.NANOSECONDS.timedWait(this, left);
    }
    return !buffer.isEmpty();
  }

  /**
   * Writes the oldest buffered events. The batch is taken under {@link #files}, so that two threads
   * cannot write the same events.
   */
  private void writeBatch() throws SQLException {
    files.lock();
    try {
      List<OaeEvent> batch;
      synchronized (this) {
        batch = buffer.stream().limit(flushCount).toList();
      }
      if (batch.isEmpty()) return;
      write(batch);
      remove(batch.size());
    } finally {
      files.unlock();
    }
  }

  private synchronized int buffered() {
    return buffer.size();
  }

  private synchronized void remove(int count) {
    for (int i = 0; i < count; i++) buffer.remove();
    bufferedSince = System.nanoTime();
  }

  private synchronized boolean isClosing() {
    return closing;
  }

  /** Waits before a retry; {@link #close} cuts the wait short, new events do not. */
  private synchronized void pause(long millis) throws InterruptedException {
    long until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(millis);
    boolean wasClosing = closing;
    for (long left = until - System.nanoTime();
        left > 0 && closing == wasClosing;
        left = until - System.nanoTime()) {
      TimeUnit.NANOSECONDS.timedWait(this, left);
    }
  }

  private void write(List<OaeEvent> batch) throws SQLException {
    try (Statement statement = connection.createStatement()) {
      // A literal BEGIN: with auto-commit off the driver starts a transaction only at the first
      // statement, and rows appended before that could not be rolled back.
      statement.execute("BEGIN TRANSACTION");
      try {
        try (var appender = ((DuckDBConnection) connection).createAppender("events")) {
          for (OaeEvent event : batch) append(appender, event);
        }
        beforeCommit.run();
        statement.execute("COMMIT");
      } catch (SQLException | RuntimeException e) {
        try {
          statement.execute("ROLLBACK");
        } catch (SQLException rollbackFailure) {
          e.addSuppressed(rollbackFailure);
        }
        throw e;
      }
    }
  }

  private static void append(org.duckdb.DuckDBAppender appender, OaeEvent event)
      throws SQLException {
    OffsetDateTime time =
        Instant.parse(event.time()).truncatedTo(ChronoUnit.MICROS).atOffset(ZoneOffset.UTC);
    appender.beginRow();
    appendString(appender, event.specVersion());
    appendString(appender, event.id());
    appendString(appender, event.source());
    appendString(appender, event.type());
    appender.append(time);
    appendString(appender, event.dataSchema());
    appendString(appender, event.partitionKey());
    appendString(appender, event.eventName());
    appendString(appender, event.sessionId());
    appendString(appender, event.traceParent());
    appendString(appender, event.traceState());
    appendString(appender, event.dataContentType());
    appendString(appender, event.data());
    appendString(appender, jsonObject(event.extensions()));
    appender.endRow();
  }

  private static void appendString(org.duckdb.DuckDBAppender appender, String value)
      throws SQLException {
    if (value == null) appender.appendNull();
    else appender.append(value);
  }

  private static String jsonObject(Map<String, String> values) {
    StringBuilder json = new StringBuilder("{");
    boolean first = true;
    for (var entry : values.entrySet()) {
      if (!first) json.append(',');
      first = false;
      json.append(quote(entry.getKey())).append(':').append(quote(entry.getValue()));
    }
    return json.append('}').toString();
  }

  private static String quote(String value) {
    StringBuilder result = new StringBuilder("\"");
    for (int i = 0; i < value.length(); i++) {
      char c = value.charAt(i);
      switch (c) {
        case '\"' -> result.append("\\\"");
        case '\\' -> result.append("\\\\");
        case '\b' -> result.append("\\b");
        case '\f' -> result.append("\\f");
        case '\n' -> result.append("\\n");
        case '\r' -> result.append("\\r");
        case '\t' -> result.append("\\t");
        default -> {
          if (c < 0x20) result.append(String.format("\\u%04x", (int) c));
          else result.append(c);
        }
      }
    }
    return result.append('\"').toString();
  }

  /**
   * Runs a read query and maps each row. It sees what is written, not what is still buffered. The
   * statement runs in a transaction that is rolled back, so it changes no table. The SQL is run as
   * given: values from users go in {@code parameters}.
   */
  public <T> List<T> query(String sql, RowMapper<T> mapper, Object... parameters)
      throws SQLException {
    // Its own connection, so that a long query does not hold up writing.
    Connection reading;
    files.lock();
    try {
      reading = ((DuckDBConnection) connection).duplicate();
    } finally {
      files.unlock();
    }
    try (reading;
        Statement control = reading.createStatement()) {
      control.execute("BEGIN TRANSACTION");
      try (PreparedStatement statement = reading.prepareStatement(sql)) {
        for (int i = 0; i < parameters.length; i++) statement.setObject(i + 1, parameters[i]);
        try (ResultSet rows = statement.executeQuery()) {
          List<T> result = new ArrayList<>();
          while (rows.next()) result.add(mapper.map(rows));
          return result;
        }
      } finally {
        control.execute("ROLLBACK");
      }
    }
  }

  /**
   * Deletes a person's events, buffered ones included: those with this {@code userId}; those of an
   * id it replaced ({@code alias}); those without a {@code userId} from an {@code anonymousId} seen
   * together with it; and those whose {@code properties} name it under one of {@code
   * personProperties}. Events accepted while this runs may remain.
   *
   * @return the number of rows deleted
   */
  public long erase(String userId, Collection<String> personProperties) throws SQLException {
    if (userId == null || userId.isEmpty()) {
      throw new IllegalArgumentException("A user id is required");
    }
    List<String> properties = List.copyOf(personProperties);
    return change(statement -> {
      statement.execute("CREATE TEMP TABLE erased_users (id VARCHAR)");
      insert("INSERT INTO erased_users VALUES (?)", List.of(userId));
      // Aliases chain, so look again until no id is new.
      while (statement.executeUpdate(
              "INSERT INTO erased_users SELECT DISTINCT data->>'$.previousId' FROM events "
                  + "WHERE data->>'$.userId' IN (SELECT id FROM erased_users) "
                  + "AND data->>'$.previousId' IS NOT NULL "
                  + "AND data->>'$.previousId' NOT IN (SELECT id FROM erased_users)")
          > 0) {}
      statement.execute(
          "CREATE TEMP TABLE erased_anonymous AS "
              + "SELECT DISTINCT data->>'$.anonymousId' AS id FROM events "
              + "WHERE data->>'$.userId' IN (SELECT id FROM erased_users) "
              + "AND data->>'$.anonymousId' IS NOT NULL");
      StringBuilder match =
          new StringBuilder(
              "coalesce(data->>'$.userId' IN (SELECT id FROM erased_users), false) "
                  + "OR (data->>'$.userId' IS NULL AND (coalesce("
                  + "data->>'$.anonymousId' IN (SELECT id FROM erased_anonymous), false) "
                  + "OR coalesce(data->>'$.anonymousId' IN (SELECT id FROM erased_users), false)))");
      for (int i = 0; i < properties.size(); i++) {
        match.append(" OR coalesce(json_extract_string(data->'$.properties', ?) = ?, false)");
      }
      long deleted;
      try (PreparedStatement delete =
          connection.prepareStatement("DELETE FROM events WHERE " + match)) {
        int index = 1;
        for (String property : properties) {
          delete.setString(index++, "$.\"" + property.replace("\"", "") + "\"");
          delete.setString(index++, userId);
        }
        deleted = delete.executeLargeUpdate();
      }
      statement.execute("DROP TABLE erased_anonymous");
      statement.execute("DROP TABLE erased_users");
      return deleted;
    });
  }

  /**
   * Deletes events whose time is before {@code before}, except those whose {@code id} is in {@code
   * keepIds} (the latest state of something that still exists, say).
   *
   * @return the number of rows deleted
   */
  public long purge(Instant before, Collection<String> keepIds) throws SQLException {
    OffsetDateTime limit = before.truncatedTo(ChronoUnit.MICROS).atOffset(ZoneOffset.UTC);
    List<String> kept = List.copyOf(keepIds);
    return change(statement -> {
      statement.execute("CREATE TEMP TABLE kept_events (id VARCHAR)");
      insert("INSERT INTO kept_events VALUES (?)", kept);
      long deleted;
      try (PreparedStatement delete =
          connection.prepareStatement(
              "DELETE FROM events WHERE time < ? AND id NOT IN (SELECT id FROM kept_events)")) {
        delete.setObject(1, limit);
        deleted = delete.executeLargeUpdate();
      }
      statement.execute("DROP TABLE kept_events");
      return deleted;
    });
  }

  /**
   * Writes what is buffered, runs a deletion in one transaction and checkpoints, so that the
   * deleted rows do not stay in the write-ahead log. Writing waits until this returns.
   */
  private long change(Change change) throws SQLException {
    files.lock();
    try {
      if (isClosing()) throw new SQLException("Sink is closed");
      for (int left = buffered(); left > 0; left -= flushCount) writeBatch();
      try (Statement statement = connection.createStatement()) {
        statement.execute("BEGIN TRANSACTION");
        long deleted;
        try {
          deleted = change.apply(statement);
          statement.execute("COMMIT");
        } catch (SQLException | RuntimeException e) {
          try {
            statement.execute("ROLLBACK");
          } catch (SQLException rollbackFailure) {
            e.addSuppressed(rollbackFailure);
          }
          throw e;
        }
        statement.execute("CHECKPOINT");
        return deleted;
      }
    } finally {
      files.unlock();
    }
  }

  private void insert(String sql, List<String> values) throws SQLException {
    try (PreparedStatement statement = connection.prepareStatement(sql)) {
      for (String value : values) {
        statement.setString(1, value);
        statement.executeUpdate();
      }
    }
  }

  /** Turns one row of a {@link #query} into a value. */
  @FunctionalInterface
  public interface RowMapper<T> {
    T map(ResultSet row) throws SQLException;
  }

  private interface Change {
    long apply(Statement statement) throws SQLException;
  }

  /**
   * Writes what is buffered and closes the file.
   *
   * @throws SQLException if events could not be written; they are lost
   */
  @Override
  public void close() throws SQLException {
    synchronized (this) {
      if (closing) return;
      closing = true;
      notifyAll();
    }
    try {
      writer.join();
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new SQLException("Interrupted while closing DuckDB sink", e);
    }
    files.lock();
    try {
      connection.close();
    } finally {
      files.unlock();
    }
    synchronized (this) {
      if (!buffer.isEmpty()) {
        throw new SQLException("DuckDB sink closed with " + buffer.size() + " events unwritten");
      }
    }
  }

  /** Settings of a sink; by default it writes every second or 1 000 events. */
  public static final class Builder {
    private final Path file;
    private Duration flushInterval = Duration.ofSeconds(1);
    private int flushCount = 1000;
    private int bufferCapacity = 10000;
    private Long memoryLimit;
    private Runnable beforeCommit = () -> {};

    private Builder(Path file) {
      this.file = file;
    }

    /** The longest an event waits before it is written. */
    public Builder flushInterval(Duration value) {
      flushInterval = value;
      return this;
    }

    /** The number of buffered events that starts a write, and the most written at once. */
    public Builder flushCount(int value) {
      flushCount = value;
      return this;
    }

    /** The most events held unwritten; {@code accept} fails beyond it. */
    public Builder bufferCapacity(int value) {
      bufferCapacity = value;
      return this;
    }

    /**
     * The most memory, in bytes, that DuckDB uses for this file, queries included. Unless set,
     * DuckDB takes a large share of the machine's memory as its limit. The buffer of unwritten
     * events is not part of it.
     */
    public Builder memoryLimit(long bytes) {
      memoryLimit = bytes;
      return this;
    }

    Builder beforeCommit(Runnable value) {
      beforeCommit = value;
      return this;
    }

    public DuckDbSink build() throws SQLException {
      return new DuckDbSink(this);
    }
  }
}
