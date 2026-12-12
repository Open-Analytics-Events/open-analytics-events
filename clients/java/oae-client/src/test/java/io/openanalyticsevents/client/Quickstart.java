package io.openanalyticsevents.client;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.nio.file.Path;
import org.junit.jupiter.api.Test;

/** Runs the standalone Java example with the reactor's compiled classes and dependencies. */
class Quickstart {
  @Test
  void sendEvent() throws Exception {
    Process example =
        new ProcessBuilder(
                Path.of(System.getProperty("java.home"), "bin", "java").toString(),
                "--class-path",
                System.getProperty("surefire.test.class.path"),
                System.getProperty("oae.example.source"),
                System.getProperty("oae.example.url"))
            .inheritIO()
            .start();
    assertEquals(0, example.waitFor(), "Java quickstart process exit code");
  }
}
