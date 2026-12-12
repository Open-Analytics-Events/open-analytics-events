package io.openanalyticsevents.model;

import io.openanalyticsevents.model.traits.GroupTraits;
import java.util.Map;

/** A group call: that the user belongs to a group. */
public final class Group extends Call<Group> {
  private GroupId groupId;
  private GroupTraits traits;

  /** The group: required, non-empty (M-group-id). */
  public Group groupId(GroupId groupId) {
    this.groupId = groupId;
    return this;
  }

  public Group groupId(String groupId) {
    return groupId(GroupId.of(groupId));
  }

  public GroupId groupId() {
    return groupId;
  }

  /** The traits of the group: the standard ones typed, and the application's own. */
  public Group traits(GroupTraits traits) {
    this.traits = traits;
    return this;
  }

  /** The traits as a JSON object, typed over the given map. */
  public Group traits(Map<String, Object> traits) {
    return traits(traits == null ? null : GroupTraits.ofMap(traits));
  }

  public GroupTraits traits() {
    return traits;
  }

  @Override
  public CallType type() {
    return CallType.GROUP;
  }

  @Override
  protected void callFields(Map<String, Object> fields) {
    if (groupId != null) fields.put("groupId", groupId.value());
    if (traits != null) fields.put("traits", traits.toMap());
  }

  @Override
  protected Group self() {
    return this;
  }
}
