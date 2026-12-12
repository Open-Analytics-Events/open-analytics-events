package io.openanalyticsevents.model;

import java.util.Map;

/** A alias call: that an earlier identity is the same user. */
public final class Alias extends Call<Alias> {
  private PreviousId previousId;

  /**
   * The earlier identity: required, non-empty (M-alias-previous-id); the user is {@link
   * #userId(UserId)}.
   */
  public Alias previousId(PreviousId previousId) {
    this.previousId = previousId;
    return this;
  }

  public Alias previousId(String previousId) {
    return previousId(PreviousId.of(previousId));
  }

  public PreviousId previousId() {
    return previousId;
  }

  @Override
  public CallType type() {
    return CallType.ALIAS;
  }

  @Override
  protected void callFields(Map<String, Object> fields) {
    if (previousId != null) fields.put("previousId", previousId.value());
  }

  @Override
  protected Alias self() {
    return this;
  }
}
