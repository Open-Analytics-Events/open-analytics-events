package io.openanalyticsevents.receiver;

import java.util.regex.Pattern;

/** W3C Trace Context of one message ({@code CE-trace-context}); invalid values are ignored. */
record TraceContext(String traceParent, String traceState) {
  static final TraceContext NONE = new TraceContext(null, null);
  private static final Pattern PARENT =
      Pattern.compile("(?!ff)[0-9a-f]{2}-(?!0{32})[0-9a-f]{32}-(?!0{16})[0-9a-f]{16}-[0-9a-f]{2}");
  private static final Pattern STATE = Pattern.compile("[\\x20-\\x7e]{1,512}");

  /** The first of a valid header pair and a valid body pair. */
  static TraceContext resolve(
      String headerParent, String headerState, String bodyParent, String bodyState) {
    boolean fromHeader = validParent(headerParent);
    String parent = fromHeader ? headerParent : bodyParent;
    if (!validParent(parent)) return NONE;
    String state = fromHeader ? headerState : bodyState;
    return new TraceContext(parent, state != null && STATE.matcher(state).matches() ? state : null);
  }

  private static boolean validParent(String value) {
    return value != null && PARENT.matcher(value).matches();
  }
}
