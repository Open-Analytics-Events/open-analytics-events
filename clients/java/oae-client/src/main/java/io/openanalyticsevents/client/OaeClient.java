package io.openanalyticsevents.client;

import io.openanalyticsevents.client.core.Client;
import io.openanalyticsevents.client.core.ClientOptions;
import io.openanalyticsevents.client.core.HttpJsonTransport;
import io.openanalyticsevents.client.core.JsonCodec;
import java.net.URI;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.function.Consumer;
import java.util.function.Supplier;

/** The default Java client: JSON over the JDK HTTP client, encoded by Jackson 3 unless replaced. */
public final class OaeClient extends Client {
  /** A client with every setting at its default; {@link #builder} changes them. */
  public OaeClient(URI url, String writeKey) {
    this(builder(url, writeKey).clientOptions());
  }

  private OaeClient(ClientOptions options) {
    super(options);
  }

  /** Settings for a client that sends to the receiver at {@code url}. */
  public static Builder builder(URI url, String writeKey) {
    return new Builder(url, writeKey);
  }

  /** Collects the settings of one {@link OaeClient}. */
  public static final class Builder {
    private final URI url;
    private final String writeKey;
    private HttpJsonTransport.Auth auth = HttpJsonTransport.Auth.BASIC;
    private String contentType = "application/json";
    private Duration requestTimeout = Duration.ofSeconds(10);
    private JsonCodec codec;
    private Consumer<ClientOptions> configure = options -> {};

    private Builder(URI url, String writeKey) {
      this.url = url;
      this.writeKey = writeKey;
    }

    /** Where the write key goes: the {@code Authorization} header (default) or the body. */
    public Builder auth(HttpJsonTransport.Auth value) {
      auth = Objects.requireNonNull(value, "auth");
      return this;
    }

    /** {@code application/json} (default) or {@code text/plain}; the body is JSON in both. */
    public Builder contentType(String value) {
      if (!"application/json".equals(value) && !"text/plain".equals(value)) {
        throw new IllegalArgumentException("contentType must be application/json or text/plain");
      }
      contentType = value;
      return this;
    }

    /** How long one request may take (default 10 seconds). */
    public Builder requestTimeout(Duration value) {
      if (value.toMillis() < 1) {
        throw new IllegalArgumentException("requestTimeout must be at least 1 ms");
      }
      requestTimeout = value;
      return this;
    }

    /** Replaces Jackson as the JSON codec. */
    public Builder codec(JsonCodec value) {
      codec = Objects.requireNonNull(value, "codec");
      return this;
    }

    /** Changes the delivery and identity options; several calls apply in order. */
    public Builder options(Consumer<ClientOptions> value) {
      configure = configure.andThen(value);
      return this;
    }

    public OaeClient build() {
      return new OaeClient(clientOptions());
    }

    private ClientOptions clientOptions() {
      ClientOptions options =
          new ClientOptions(
              new HttpJsonTransport(
                  codec != null ? codec : new JacksonJsonCodec(),
                  new JdkHttpSend(url, requestTimeout.toMillis()),
                  writeKey,
                  auth,
                  contentType));
      configure.accept(options);
      Supplier<Map<String, Object>> applicationContext = options.context();
      options.context(() -> {
        Map<String, Object> context = new LinkedHashMap<>();
        context.put("library", Map.of("name", "oae-client", "version", "0.1.0"));
        Map<String, Object> more = applicationContext.get();
        if (more != null) context.putAll(more);
        return context;
      });
      return options;
    }
  }
}
