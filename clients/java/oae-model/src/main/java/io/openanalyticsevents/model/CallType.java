package io.openanalyticsevents.model;

import java.util.Locale;

/** The six calls of the OAE model: a closed set (M-call-type). */
public enum CallType {
  IDENTIFY,
  TRACK,
  PAGE,
  SCREEN,
  GROUP,
  ALIAS;

  /** The name on the wire. */
  public String wireName() {
    return name().toLowerCase(Locale.ROOT);
  }
}
