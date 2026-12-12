package io.openanalyticsevents.model;

import io.openanalyticsevents.model.traits.UserTraits;
import java.util.Map;

/** An identify call: who the user is, with optional traits. */
public final class Identify extends Call<Identify> {
  private UserTraits traits;

  /** The traits of the user: the standard ones typed, and the application's own. */
  public Identify traits(UserTraits traits) {
    this.traits = traits;
    return this;
  }

  /** The traits as a JSON object, typed over the given map. */
  public Identify traits(Map<String, Object> traits) {
    return traits(traits == null ? null : UserTraits.ofMap(traits));
  }

  public UserTraits traits() {
    return traits;
  }

  @Override
  public CallType type() {
    return CallType.IDENTIFY;
  }

  @Override
  protected void callFields(Map<String, Object> fields) {
    if (traits != null) fields.put("traits", traits.toMap());
  }

  @Override
  protected Identify self() {
    return this;
  }
}
