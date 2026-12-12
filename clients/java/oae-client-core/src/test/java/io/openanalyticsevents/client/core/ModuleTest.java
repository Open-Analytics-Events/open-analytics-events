package io.openanalyticsevents.client.core;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import org.junit.jupiter.api.Test;

/** Placeholder until PLAN-04 adds the messages: it pins what every later test relies on. */
class ModuleTest {

  @Test
  void moduleNamesItself() {
    assertEquals("oae-client-core", Module.NAME);
  }

  @Test
  void classesAreCompiledForJava17() throws IOException {
    assertEquals(61, classMajorVersion(Module.class));
  }

  /** The major version from a class file's header (0xCAFEBABE, then minor, then major). */
  private static int classMajorVersion(Class<?> type) throws IOException {
    String file = "/" + type.getName().replace('.', '/') + ".class";
    try (InputStream in = ModuleTest.class.getResourceAsStream(file)) {
      assertNotNull(in, file);
      DataInputStream data = new DataInputStream(in);
      assertEquals(0xCAFEBABE, data.readInt(), "magic");
      data.readUnsignedShort(); // minor
      return data.readUnsignedShort();
    }
  }
}
