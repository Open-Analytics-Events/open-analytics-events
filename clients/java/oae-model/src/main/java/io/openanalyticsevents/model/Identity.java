package io.openanalyticsevents.model;

/**
 * Who made the call: at least one of a {@link UserId} and an {@link AnonymousId}
 * (M-identity-least-one).
 */
public record Identity(UserId userId, AnonymousId anonymousId) {

  private static final Identity NONE = new Identity(null, null);

  public static Identity none() {
    return NONE;
  }

  public static Identity of(UserId userId) {
    return new Identity(userId, null);
  }

  public static Identity of(AnonymousId anonymousId) {
    return new Identity(null, anonymousId);
  }

  public static Identity of(UserId userId, AnonymousId anonymousId) {
    return new Identity(userId, anonymousId);
  }

  /**
   * Whether one of the two is given; whether it is filled is a rule (M-identity-ids), not a fact of
   * this object.
   */
  public boolean isGiven() {
    return userId != null || anonymousId != null;
  }

  /** The identity with a user id added or replaced. */
  public Identity withUserId(UserId id) {
    return new Identity(id, anonymousId);
  }

  /** The identity with an anonymous id added or replaced. */
  public Identity withAnonymousId(AnonymousId id) {
    return new Identity(userId, id);
  }
}
