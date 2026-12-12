package io.openanalyticsevents.oae.v1;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.google.protobuf.Descriptors.FieldDescriptor;
import org.junit.jupiter.api.Test;

/** The generated types load with the pinned runtime and describe the model as spec/proto says. */
final class GeneratedTypesTest {
  @Test
  void trackDescribesItsFields() {
    Track track = Track.newBuilder().setType("track").setEvent("Signed up").build();
    assertEquals("Signed up", track.getEvent());
    assertEquals(
        "event", Track.getDescriptor().findFieldByNumber(Track.EVENT_FIELD_NUMBER).getName());
    assertEquals(
        FieldDescriptor.Type.MESSAGE,
        Track.getDescriptor().findFieldByNumber(Track.PROPERTIES_FIELD_NUMBER).getType());
  }
}
