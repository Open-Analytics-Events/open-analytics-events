package io.openanalyticsevents.model;

/** Keys OAE reserves in the context: today only the format revision (M-oae-context). */
public record OaeContext(String specVersion) {

  /** The context of a message that follows the current format. */
  public static OaeContext current() {
    return new OaeContext(Module.SPEC_VERSION);
  }
}
