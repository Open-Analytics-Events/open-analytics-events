package io.openanalyticsevents.receiver;

import com.github.f4b6a3.uuid.factory.standard.TimeOrderedEpochFactory;
import com.networknt.schema.Schema;
import io.openanalyticsevents.io.EventSink;
import io.openanalyticsevents.io.OaeEvent;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.text.Normalizer;
import java.time.Clock;
import java.time.DateTimeException;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Function;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

public final class OaeReceiver {
  private static final DateTimeFormatter TIME =
      DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC);
  private static final System.Logger LOG = System.getLogger(OaeReceiver.class.getName());
  private static final Set<String> IDENTIFIER_TRAITS =
      Set.of(
          "address",
          "email",
          "firstName",
          "id",
          "lastName",
          "name",
          "phone",
          "username",
          "website");
  private final List<Source> sources;
  private final Registry registry;
  private final EventSink sink;
  private final EventSink deadLetterSink;
  private final String partitionSecret;
  private final String piiSecret;
  private final Duration sinkTimeout;
  private final int maxMessageBytes;
  private final int maxRequestBytes;
  private final Clock clock;
  private final JsonMapper mapper = IngestSchemas.mapper();
  private final Map<String, Schema> schemas = new HashMap<>();
  private final AtomicLong quarantineDropped = new AtomicLong();
  private final ConcurrentHashMap<String, AtomicLong> consentDropped = new ConcurrentHashMap<>();
  // UUIDv7 ({@code CE-id}), made as in the Java client.
  private final TimeOrderedEpochFactory messageIds =
      new TimeOrderedEpochFactory(new SecureRandom());

  private OaeReceiver(Builder builder) {
    sources = List.copyOf(builder.sources);
    registry = builder.registry;
    sink = builder.sink;
    deadLetterSink = builder.deadLetterSink;
    partitionSecret = builder.partitionSecret;
    piiSecret = builder.piiSecret;
    sinkTimeout = builder.sinkTimeout;
    maxMessageBytes = builder.maxMessageBytes;
    maxRequestBytes = builder.maxRequestBytes;
    clock = builder.clock;
    if (deadLetterSink == null) {
      for (Source source : sources) {
        if (source.unplannedMode() == Source.UnplannedMode.QUARANTINE) {
          LOG.log(
              System.Logger.Level.WARNING,
              "Source {0} uses quarantine without a dead-letter sink; unplanned events will be dropped",
              source.id());
        }
      }
    }
    var loader = new IngestSchemas();
    for (String call : List.of("identify", "track", "page", "screen", "group", "alias", "batch"))
      schemas.put(call, loader.load(call));
  }

  public static Builder builder(Registry registry, EventSink sink) {
    return new Builder(registry, sink);
  }

  public long quarantineDropped() {
    return quarantineDropped.get();
  }

  public long consentDropped() {
    return consentDropped.values().stream().mapToLong(AtomicLong::get).sum();
  }

  public long consentDropped(String category) {
    AtomicLong counter = consentDropped.get(category);
    return counter == null ? 0L : counter.get();
  }

  public Map<String, Long> consentDroppedByCategory() {
    Map<String, Long> snapshot = new HashMap<>();
    consentDropped.forEach((k, v) -> snapshot.put(k, v.get()));
    return Map.copyOf(snapshot);
  }

  /** Never throws: a failure is a response. */
  public CompletionStage<ReceiverResponse> handle(ReceiverRequest request) {
    try {
      String path = request.path().split("\\?", 2)[0];
      String method = request.method().toUpperCase(Locale.ROOT);
      if (path.equals("/healthz") || path.equals("/readyz")) return done(health(method));
      String call = path.startsWith("/v1/") ? path.substring(4) : "";
      if (!schemas.containsKey(call)) return done(ReceiverResponse.problem(404, "not_found"));
      if (method.equals("OPTIONS")) return done(preflight(request));
      if (!method.equals("POST")) return done(methodNotAllowed("POST, OPTIONS"));
      return ingest(request, call);
    } catch (Exception e) {
      // The exception may quote the request, so only its class is logged.
      LOG.log(System.Logger.Level.ERROR, "Request failed: {0}", e.getClass().getName());
      return done(ReceiverResponse.problem(500, "internal_error"));
    }
  }

  private static CompletionStage<ReceiverResponse> done(ReceiverResponse response) {
    return CompletableFuture.completedFuture(response);
  }

  private static ReceiverResponse methodNotAllowed(String allowed) {
    return ReceiverResponse.problem(405, "method_not_allowed").with(Map.of("allow", allowed));
  }

  private static ReceiverResponse health(String method) {
    if (!method.equals("GET") && !method.equals("HEAD")) return methodNotAllowed("GET, HEAD");
    var ok = ReceiverResponse.json(200, "{\"status\":\"ok\"}");
    return method.equals("GET") ? ok : new ReceiverResponse(200, ok.headers(), new byte[0]);
  }

  private static Map<String, String> cors(String origin) {
    return Map.of(
        "access-control-allow-origin",
        origin,
        "access-control-expose-headers",
        "Retry-After",
        "vary",
        "Origin");
  }

  private ReceiverResponse preflight(ReceiverRequest request) {
    String origin = request.header("origin");
    if (origin == null || sources.stream().noneMatch(s -> s.allowedOrigins().contains(origin)))
      return ReceiverResponse.problem(403, "forbidden_origin");
    return new ReceiverResponse(204, cors(origin), new byte[0])
        .with(
            Map.of(
                "access-control-allow-methods",
                "POST, OPTIONS",
                "access-control-allow-headers",
                "Authorization, Content-Type, traceparent, tracestate"));
  }

  private CompletionStage<ReceiverResponse> ingest(ReceiverRequest request, String call) {
    String contentType = request.header("content-type");
    if (contentType != null) {
      String media = contentType.split(";", 2)[0].trim().toLowerCase(Locale.ROOT);
      if (!media.isEmpty() && !media.equals("application/json") && !media.equals("text/plain"))
        return done(ReceiverResponse.problem(415, "unsupported_media_type"));
    }
    byte[] bytes = request.body();
    if (bytes.length > (call.equals("batch") ? maxRequestBytes : maxMessageBytes))
      return done(ReceiverResponse.problem(413, "payload_too_large"));
    JsonNode parsed;
    try {
      parsed = mapper.readTree(bytes);
    } catch (JacksonException e) {
      return done(ReceiverResponse.problem(400, "invalid_json"));
    }
    if (parsed.isMissingNode()) return done(ReceiverResponse.problem(400, "invalid_json"));
    if (!(parsed instanceof ObjectNode body))
      return done(ReceiverResponse.problem(400, "invalid_body"));
    Source source = authenticate(writeKey(request.header("authorization"), body));
    if (source == null) return done(ReceiverResponse.problem(401, "unauthorized"));
    String origin = request.header("origin");
    if (origin == null) return accept(request, call, body, source);
    if (!source.allowedOrigins().contains(origin))
      return done(ReceiverResponse.problem(403, "forbidden_origin"));
    return accept(request, call, body, source).thenApply(response -> response.with(cors(origin)));
  }

  private Source authenticate(String writeKey) {
    if (writeKey == null) return null;
    byte[] given = writeKey.getBytes(StandardCharsets.UTF_8);
    Source found = null;
    for (var source : sources) {
      if (MessageDigest.isEqual(given, source.writeKey().getBytes(StandardCharsets.UTF_8)))
        found = source;
    }
    return found;
  }

  /** What one request is checked against, and where its messages end up. */
  private record Intake(
      Source source, Instant receivedAt, List<OaeEvent> accepted, List<OaeEvent> quarantined) {}

  private CompletionStage<ReceiverResponse> accept(
      ReceiverRequest request, String call, ObjectNode body, Source source) {
    var intake = new Intake(source, clock.instant(), new ArrayList<>(), new ArrayList<>());
    ArrayNode rejected = mapper.createArrayNode();
    if (call.equals("batch")) {
      if (!body.path("batch").isArray()
          || body.path("batch").isEmpty()
          || !schemas.get("batch").validate(wrapperForCheck(body)).isEmpty())
        return done(ReceiverResponse.problem(400, "invalid_shape"));
      int index = 0;
      for (JsonNode raw : body.path("batch")) {
        String error = batchItem(raw, body, intake);
        if (error != null)
          rejected.add(mapper.createObjectNode().put("index", index).put("code", error));
        index++;
      }
    } else {
      if (body.has("type") && !call.equals(body.path("type").asString("")))
        return done(ReceiverResponse.problem(422, "type_mismatch"));
      body.put("type", call);
      var trace =
          trace(request.header("traceparent"), request.header("tracestate"), body.path("context"));
      String error = process(body, call, trace, intake);
      if (error != null) return done(ReceiverResponse.problem(422, error));
    }
    return publish(intake.accepted(), intake.quarantined())
        .thenApply(published -> {
          if (!published)
            return ReceiverResponse.problem(503, "sink_publish_failed")
                .with(Map.of("retry-after", "5"));
          ObjectNode response = mapper.createObjectNode().put("success", true);
          if (!rejected.isEmpty()) response.set("rejected", rejected);
          return ReceiverResponse.json(200, response.toString());
        });
  }

  /** Checks one batch item; the request's trace headers do not apply to it. */
  private String batchItem(JsonNode raw, ObjectNode body, Intake intake) {
    if (raw.toString().getBytes(StandardCharsets.UTF_8).length > maxMessageBytes)
      return "payload_too_large";
    if (!(raw instanceof ObjectNode)) return "invalid_shape";
    ObjectNode item = (ObjectNode) raw.deepCopy();
    String type = item.path("type").asString("");
    if (type.equals("batch") || !schemas.containsKey(type)) return "invalid_shape";
    if (body.has("sentAt") && !item.has("sentAt")) item.set("sentAt", body.get("sentAt"));
    if (body.has("context")) {
      if (!item.has("context")) item.set("context", body.get("context").deepCopy());
      else if (item.get("context") instanceof ObjectNode own) {
        ObjectNode merged = (ObjectNode) body.get("context").deepCopy();
        merged.setAll(own);
        item.set("context", merged);
      }
    }
    return process(item, type, trace(null, null, item.path("context")), intake);
  }

  private static TraceContext trace(String headerParent, String headerState, JsonNode context) {
    return TraceContext.resolve(
        headerParent,
        headerState,
        context.path("traceparent").asString(null),
        context.path("tracestate").asString(null));
  }

  /** Adds the message's event to the intake, or returns the reason to reject it. */
  private String process(ObjectNode message, String call, TraceContext trace, Intake intake) {
    if (!schemas.get(call).validate(message).isEmpty()) return "invalid_shape";
    Source source = intake.source();
    String eventSlug = null;
    boolean quarantine = false;
    if (call.equals("track")) {
      try {
        eventSlug = slug(message.path("event").asString());
      } catch (IllegalArgumentException e) {
        return "invalid_event_name";
      }
      if (!registry.planned(eventSlug)) {
        if (source.unplannedMode() == Source.UnplannedMode.REJECT) return "unplanned_event";
        quarantine = source.unplannedMode() == Source.UnplannedMode.QUARANTINE;
      }
    }
    if (!message.has("messageId")) message.put("messageId", messageIds.create().toString());
    String receivedAt = TIME.format(intake.receivedAt());
    ObjectNode data = dataFor(message, receivedAt, source.keepIp());
    Registry.Version selected = null;
    if (call.equals("track") && registry.planned(eventSlug)) {
      var result =
          registry.validateTrack(
              eventSlug, data, intake.receivedAt().atZone(ZoneOffset.UTC).toLocalDate());
      if (result.valid()) selected = result.version();
      else if (result.matched()) return "schema_violation";
      else if (source.unplannedMode() == Source.UnplannedMode.REJECT) return "unplanned_event";
      else quarantine = source.unplannedMode() == Source.UnplannedMode.QUARANTINE;
    }
    if (selected == null && !registry.validateCore(call, data).isEmpty()) return "schema_violation";

    Registry.PrivacyPolicy policy =
        selected != null ? selected.privacy() : Registry.PrivacyPolicy.NONE;
    if (!applyPrivacy(data, call, policy, source.piiAction())) return null;

    boolean track = call.equals("track");
    String type = registry.typePrefix() + "." + call;
    if (track) type += "." + (selected == null ? "unplanned" : eventSlug);
    type += ".v" + (selected == null ? 1 : selected.major());
    String dataSchema =
        selected != null ? selected.uri() : track ? null : registry.coreSchema(call);
    String identity = message.path("userId").asString("");
    if (identity.isEmpty()) identity = message.path("anonymousId").asString("");
    (quarantine ? intake.quarantined() : intake.accepted())
        .add(
            new OaeEvent(
                message.path("messageId").asString(),
                "urn:oae:" + source.id(),
                type,
                correctedTime(message, intake.receivedAt()),
                dataSchema,
                partitionKey(identity),
                track ? message.path("event").asString() : null,
                message.path("context").path("sessionId").asString(null),
                trace.traceParent(),
                trace.traceState(),
                mapper.writeValueAsString(data),
                quarantine ? Map.of("dlqreason", "unplanned_event") : Map.of()));
    return null;
  }

  /** {@code receivedAt - (sentAt - timestamp)}, never later than {@code receivedAt}. */
  private static String correctedTime(JsonNode message, Instant received) {
    if (message.has("timestamp") && message.has("sentAt")) {
      try {
        Instant sent = Instant.parse(message.path("sentAt").asString());
        Instant original = Instant.parse(message.path("timestamp").asString());
        Instant corrected = received.minus(Duration.between(original, sent));
        int year = corrected.atZone(ZoneOffset.UTC).getYear();
        if (corrected.isBefore(received) && year >= 0 && year <= 9999)
          return TIME.format(corrected);
      } catch (DateTimeException | ArithmeticException e) {
        // A time the schema lets through but Java cannot read: keep receivedAt.
      }
    }
    return TIME.format(received);
  }

  private boolean applyPrivacy(
      ObjectNode data, String call, Registry.PrivacyPolicy policy, Source.PiiAction action) {
    JsonNode consent = data.get("context") instanceof ObjectNode ctx ? ctx.get("consent") : null;
    for (String category : policy.consentCategories()) {
      if (!(consent instanceof ObjectNode consentObj)
          || !consentObj.path(category).isBoolean()
          || !consentObj.path(category).asBoolean()) {
        consentDropped.computeIfAbsent(category, ignored -> new AtomicLong()).incrementAndGet();
        return false;
      }
    }
    if (action == Source.PiiAction.ALLOW) return true;
    if (!policy.directProperties().isEmpty() && data.has("properties")) {
      if (data.get("properties") instanceof ObjectNode props) {
        protect(props, policy.directProperties(), action);
      } else {
        data.remove("properties");
      }
    }
    if (call.equals("identify") && data.has("traits")) {
      if (data.get("traits") instanceof ObjectNode traits) {
        protect(traits, IDENTIFIER_TRAITS, action);
      } else {
        data.remove("traits");
      }
    }
    if (data.get("context") instanceof ObjectNode ctx && ctx.has("traits")) {
      if (ctx.get("traits") instanceof ObjectNode traits) {
        protect(traits, IDENTIFIER_TRAITS, action);
      } else {
        ctx.remove("traits");
      }
    }
    return true;
  }

  private void protect(ObjectNode container, Iterable<String> names, Source.PiiAction action) {
    for (String name : names) {
      if (!container.has(name)) continue;
      JsonNode value = container.get(name);
      if (action == Source.PiiAction.DROP || !value.isString()) {
        container.remove(name);
      } else {
        container.put(name, HexFormat.of().formatHex(hmacSha256(piiSecret, value.asString())));
      }
    }
  }

  private static byte[] hmacSha256(String secret, String value) {
    try {
      Mac mac = Mac.getInstance("HmacSHA256");
      mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
      return mac.doFinal(utf8(value));
    } catch (GeneralSecurityException e) {
      throw new IllegalStateException("HmacSHA256 is unavailable", e);
    }
  }

  /** As Node encodes it: U+FFFD for an unpaired surrogate, where Java would write {@code ?}. */
  private static byte[] utf8(String value) {
    var text = new StringBuilder(value.length());
    value
        .codePoints()
        .forEach(c ->
            text.appendCodePoint(
                c >= Character.MIN_SURROGATE && c <= Character.MAX_SURROGATE ? 0xFFFD : c));
    return text.toString().getBytes(StandardCharsets.UTF_8);
  }

  private String partitionKey(String identity) {
    return HexFormat.of().formatHex(hmacSha256(partitionSecret, identity), 0, 16);
  }

  /** The CloudEvents {@code data} of a message ({@code CE-data}). */
  private static ObjectNode dataFor(ObjectNode message, String receivedAt, boolean keepIp) {
    ObjectNode data = message.deepCopy();
    for (String field :
        List.of("messageId", "type", "timestamp", "writeKey", "originalTimestamp", "receivedAt"))
      data.remove(field);
    if (message.has("timestamp")) data.set("originalTimestamp", message.get("timestamp"));
    data.put("receivedAt", receivedAt);
    if (data.get("context") instanceof ObjectNode context && !context.isEmpty()) {
      context.remove("traceparent");
      context.remove("tracestate");
      if (!keepIp) context.remove("ip");
      if (context.isEmpty()) data.remove("context");
    }
    return data;
  }

  private CompletionStage<Boolean> publish(List<OaeEvent> accepted, List<OaeEvent> quarantined) {
    List<CompletableFuture<Void>> calls = new ArrayList<>();
    if (!accepted.isEmpty()) calls.add(call(sink, accepted));
    if (!quarantined.isEmpty()) {
      if (deadLetterSink == null) quarantineDropped.addAndGet(quarantined.size());
      else calls.add(call(deadLetterSink, quarantined));
    }
    return CompletableFuture.allOf(calls.toArray(CompletableFuture[]::new))
        .handle((ignored, error) -> {
          if (error != null) LOG.log(System.Logger.Level.WARNING, "A sink failed");
          return error == null;
        });
  }

  private CompletableFuture<Void> call(EventSink target, List<OaeEvent> events) {
    try {
      // A copy of the stage takes the timeout, so the sink's own future is left alone.
      return target
          .accept(List.copyOf(events))
          .thenApply(Function.identity())
          .toCompletableFuture()
          .orTimeout(sinkTimeout.toMillis(), TimeUnit.MILLISECONDS);
    } catch (RuntimeException e) {
      return CompletableFuture.failedFuture(e);
    }
  }

  /** The batch with a stand-in item, to check the wrapper without judging its items. */
  private ObjectNode wrapperForCheck(ObjectNode body) {
    ObjectNode copy = body.deepCopy();
    copy.set(
        "batch",
        mapper
            .createArrayNode()
            .add(
                mapper
                    .createObjectNode()
                    .put("type", "identify")
                    .put("userId", "__wrapper_check__")));
    return copy;
  }

  /** HTTP Basic with the key as user and no password; the body only without that header. */
  private static String writeKey(String authorization, ObjectNode body) {
    if (authorization != null && !authorization.isEmpty()) {
      String value = authorization.trim();
      if (!value.regionMatches(true, 0, "Basic ", 0, 6)) return null;
      try {
        String decoded =
            new String(
                Base64.getDecoder().decode(value.substring(6).trim()), StandardCharsets.UTF_8);
        int colon = decoded.indexOf(':');
        return colon > 0 && colon == decoded.length() - 1 ? decoded.substring(0, colon) : null;
      } catch (IllegalArgumentException e) {
        return null;
      }
    }
    String key = body.path("writeKey").asString("");
    return key.isEmpty() ? null : key;
  }

  static String slug(String name) {
    String slug =
        Normalizer.normalize(name, Normalizer.Form.NFKD)
            .replaceAll("\\p{M}+", "")
            .toLowerCase(Locale.ROOT)
            .replaceAll("[^a-z0-9]+", "_")
            .replaceAll("^_+|_+$", "");
    if (slug.isEmpty()) throw new IllegalArgumentException("invalid_event_name");
    if (Character.isDigit(slug.charAt(0))) slug = "e_" + slug;
    return (slug.length() > 64 ? slug.substring(0, 64) : slug).replaceAll("_+$", "");
  }

  public static final class Builder {
    private final Registry registry;
    private final EventSink sink;
    private final List<Source> sources = new ArrayList<>();
    private EventSink deadLetterSink;
    private String partitionSecret = "";
    private String piiSecret = "";
    private Duration sinkTimeout = Duration.ofSeconds(5);
    private int maxMessageBytes = 32768;
    private int maxRequestBytes = 512000;
    private Clock clock = Clock.systemUTC();

    private Builder(Registry registry, EventSink sink) {
      this.registry = java.util.Objects.requireNonNull(registry);
      this.sink = java.util.Objects.requireNonNull(sink);
    }

    public Builder source(Source source) {
      sources.add(source);
      return this;
    }

    public Builder deadLetterSink(EventSink sink) {
      deadLetterSink = sink;
      return this;
    }

    public Builder partitionSecret(String secret) {
      partitionSecret = secret;
      return this;
    }

    public Builder piiSecret(String secret) {
      piiSecret = secret;
      return this;
    }

    public Builder sinkTimeout(Duration timeout) {
      sinkTimeout = timeout;
      return this;
    }

    public Builder maxMessageBytes(int bytes) {
      maxMessageBytes = bytes;
      return this;
    }

    public Builder maxRequestBytes(int bytes) {
      maxRequestBytes = bytes;
      return this;
    }

    public Builder clock(Clock value) {
      clock = value;
      return this;
    }

    public OaeReceiver build() {
      if (sources.isEmpty()) throw new IllegalStateException("At least one source is required");
      if (sources.stream().map(Source::id).distinct().count() != sources.size()
          || sources.stream().map(Source::writeKey).distinct().count() != sources.size())
        throw new IllegalStateException("Source ids and write keys must be unique");
      if (partitionSecret == null || partitionSecret.isEmpty())
        throw new IllegalStateException("A partition secret is required");
      if ((piiSecret == null || piiSecret.isEmpty())
          && sources.stream().anyMatch(s -> s.piiAction() == Source.PiiAction.HASH))
        throw new IllegalStateException("A PII secret is required when any source hashes");
      if (maxMessageBytes <= 0 || maxRequestBytes <= 0 || sinkTimeout.toMillis() <= 0)
        throw new IllegalStateException("Size limits and the sink timeout must be positive");
      return new OaeReceiver(this);
    }
  }
}
