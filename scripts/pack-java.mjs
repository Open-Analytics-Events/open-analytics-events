// Build, install into an empty local repo, verify metadata/sources/javadoc, and build a Java consumer.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = readFileSync(join(REPO, "clients", "java", "pom.xml"), "utf8").match(
  /<artifactId>oae-client-parent<\/artifactId>\s*<version>([^<]+)<\/version>/,
)[1];
const WORK = join(REPO, "work", "tmp", "java-pack");
const M2 = join(WORK, "m2");
const CONSUMER = join(WORK, "consumer");

const PARENTS = ["oae-client-parent", "oae-server-parent"];
const JARS = [
  "oae-proto",
  "oae-model",
  "oae-client-core",
  "oae-client",
  "oae-io",
  "oae-receiver",
  "oae-io-duckdb",
];

function run(cmd, args, cwd) {
  execFileSync(cmd, args, { cwd, stdio: "inherit" });
}

rmSync(WORK, { recursive: true, force: true });
mkdirSync(M2, { recursive: true });
mkdirSync(join(CONSUMER, "src", "main", "java", "example"), { recursive: true });

const mvnArgs = [
  "-B",
  "-Prelease",
  "-Dgpg.skip=true",
  "-DskipTests",
  `-Dmaven.repo.local=${M2}`,
  "clean",
  "install",
];

console.log("1. Installing clients/java with -Prelease into empty repo...");
run("./mvnw", mvnArgs, join(REPO, "clients", "java"));

console.log("2. Installing server/java with -Prelease into empty repo...");
run("./mvnw", mvnArgs, join(REPO, "server", "java"));

console.log("3. Checking installed artifacts (POM metadata, sources, javadoc)...");
const groupDir = join(M2, "io", "openanalyticsevents");
const requiredParentTags = [
  "<name>",
  "<description>",
  "<url>",
  "<licenses>",
  "<developers>",
  "<scm>",
];

for (const parent of PARENTS) {
  const pomPath = join(groupDir, parent, VERSION, `${parent}-${VERSION}.pom`);
  if (!existsSync(pomPath)) throw new Error(`Missing parent POM: ${pomPath}`);
  const xml = readFileSync(pomPath, "utf8");
  for (const tag of requiredParentTags) {
    if (!xml.includes(tag)) throw new Error(`${parent} POM missing ${tag}`);
  }
  console.log(`   OK ${parent}:${VERSION} (pom)`);
}

for (const art of JARS) {
  const dir = join(groupDir, art, VERSION);
  for (const suffix of [".pom", ".jar", "-sources.jar", "-javadoc.jar"]) {
    const file = join(dir, `${art}-${VERSION}${suffix}`);
    if (!existsSync(file)) throw new Error(`Missing artifact file: ${file}`);
  }
  const xml = readFileSync(join(dir, `${art}-${VERSION}.pom`), "utf8");
  for (const tag of ["<name>", "<description>"]) {
    if (!xml.includes(tag)) throw new Error(`${art} POM missing ${tag}`);
  }
  console.log(`   OK ${art}:${VERSION} (pom, jar, sources, javadoc)`);
}

console.log("4. Building and running consumer against empty repo...");
const consumerPom = `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <groupId>example</groupId>
  <artifactId>oae-java-pack-consumer</artifactId>
  <version>0.0.1</version>
  <properties>
    <maven.compiler.release>17</maven.compiler.release>
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
  </properties>
  <dependencies>
    <dependency>
      <groupId>io.openanalyticsevents</groupId>
      <artifactId>oae-client</artifactId>
      <version>${VERSION}</version>
    </dependency>
    <dependency>
      <groupId>io.openanalyticsevents</groupId>
      <artifactId>oae-receiver</artifactId>
      <version>${VERSION}</version>
    </dependency>
    <dependency>
      <groupId>io.openanalyticsevents</groupId>
      <artifactId>oae-io-duckdb</artifactId>
      <version>${VERSION}</version>
    </dependency>
  </dependencies>
</project>
`;

// An application of its own: the client sends over HTTP to the receiver, which hands on to a sink.
const consumerMain = `package example;

import com.sun.net.httpserver.HttpServer;
import io.openanalyticsevents.client.OaeClient;
import io.openanalyticsevents.io.duckdb.DuckDbSink;
import io.openanalyticsevents.model.Track;
import io.openanalyticsevents.receiver.OaeReceiver;
import io.openanalyticsevents.receiver.ReceiverRequest;
import io.openanalyticsevents.receiver.Registry;
import io.openanalyticsevents.receiver.Source;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.file.Path;
import java.sql.DriverManager;
import java.util.HashMap;
import java.util.Set;

public final class Main {
  public static void main(String[] args) throws Exception {
    var sink = DuckDbSink.builder(Path.of(args[1])).build();
    var receiver =
        OaeReceiver.builder(Registry.load(Path.of(args[0])), sink)
            .source(new Source("app", "wk_pack_test", Set.of(), Source.UnplannedMode.ALLOW, false))
            .partitionSecret("made-up-partition-secret")
            .piiSecret("made-up-pii-secret")
            .build();
    var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    server.createContext(
        "/",
        exchange -> {
          var headers = new HashMap<String, String>();
          exchange.getRequestHeaders().forEach((name, values) -> headers.put(name, values.get(0)));
          var response =
              receiver
                  .handle(
                      new ReceiverRequest(
                          exchange.getRequestMethod(),
                          exchange.getRequestURI().getPath(),
                          headers,
                          exchange.getRequestBody().readAllBytes()))
                  .toCompletableFuture()
                  .join();
          response.headers().forEach(exchange.getResponseHeaders()::set);
          byte[] body = response.body();
          exchange.sendResponseHeaders(response.status(), body.length == 0 ? -1 : body.length);
          exchange.getResponseBody().write(body);
          exchange.close();
        });
    server.start();
    try (var client =
        OaeClient.builder(
                URI.create("http://127.0.0.1:" + server.getAddress().getPort()), "wk_pack_test")
            .build()) {
      client.track(new Track().userId("example-user").event("Pack Java Event"));
    } finally {
      server.stop(0);
    }
    sink.close();
    try (var connection = DriverManager.getConnection("jdbc:duckdb:" + Path.of(args[1]).toAbsolutePath());
        var statement = connection.createStatement();
        var row = statement.executeQuery("SELECT count(*), min(eventname) FROM events_deduplicated")) {
      row.next();
      if (row.getLong(1) != 1 || !row.getString(2).equals("Pack Java Event")) {
        throw new AssertionError("expected one stored track event, got " + row.getLong(1));
      }
      System.out.println("Consumer verified: the receiver stored " + row.getString(2));
    }
  }
}
`;

writeFileSync(join(CONSUMER, "pom.xml"), consumerPom);
writeFileSync(join(CONSUMER, "src", "main", "java", "example", "Main.java"), consumerMain);

const mvnw = join(REPO, "clients", "java", "mvnw");
const classpathFile = join(CONSUMER, "classpath.txt");
run(
  mvnw,
  [
    "-B",
    `-Dmaven.repo.local=${M2}`,
    "compile",
    "org.apache.maven.plugins:maven-dependency-plugin:3.8.1:build-classpath",
    `-Dmdep.outputFile=${classpathFile}`,
  ],
  CONSUMER,
);
const classpath = [join(CONSUMER, "target", "classes"), readFileSync(classpathFile, "utf8")];
run(
  "java",
  [
    "-cp",
    classpath.join(delimiter),
    "example.Main",
    join(REPO, "registry"),
    join(WORK, "consumer-events.duckdb"),
  ],
  CONSUMER,
);
