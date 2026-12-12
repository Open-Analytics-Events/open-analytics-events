import { v7 } from "uuid";

export type Persistence = "memory" | "localStorage";

interface State {
  anonymousId: string;
  userId?: string | undefined;
  sessionId: string;
  lastActiveMs: number;
}

const KEY = "openanalyticsevents:identity";

/**
 * The ids of the visitor. In `memory` nothing is read from or written to the device; in
 * `localStorage` the stored state is read at each use, so that tabs share it.
 */
export class Identity {
  private persistence: Persistence = "memory";
  private state: State;
  private readonly clock: () => number;
  private readonly sessionTimeoutMs: number;

  constructor(clock: () => number, sessionTimeoutMs: number, anonymousId?: string) {
    this.clock = clock;
    this.sessionTimeoutMs = sessionTimeoutMs;
    this.state = this.fresh(anonymousId);
  }

  /** The ids of a call made now; the session starts anew after the idle timeout. */
  use(): { anonymousId: string; userId?: string | undefined; sessionId: string } {
    const state = this.read() ?? this.state;
    const now = this.clock();
    if (now - state.lastActiveMs > this.sessionTimeoutMs) state.sessionId = v7();
    state.lastActiveMs = now;
    this.write(state);
    return state;
  }

  remember(userId: string): void {
    this.write({ ...(this.read() ?? this.state), userId });
  }

  reset(): void {
    this.write(this.fresh());
  }

  /** Goes back to memory and erases what an earlier page may have stored. */
  forget(): void {
    this.setPersistence("memory");
    attempt(() => localStorage.removeItem(KEY));
  }

  setPersistence(persistence: Persistence): void {
    if (persistence === this.persistence) return;
    if (persistence === "memory") {
      this.state = this.read() ?? this.state;
      this.persistence = persistence;
      attempt(() => localStorage.removeItem(KEY));
      return;
    }
    this.persistence = persistence;
    const stored = this.read();
    // A returning visitor keeps the stored ids, unless another user has identified since the page loaded.
    const sameUser = !this.state.userId || !stored?.userId || stored.userId === this.state.userId;
    if (stored && sameUser) this.write({ ...stored, userId: this.state.userId ?? stored.userId });
    else this.write(this.state);
  }

  private fresh(anonymousId?: string): State {
    return { anonymousId: anonymousId ?? v7(), sessionId: v7(), lastActiveMs: this.clock() };
  }

  private read(): State | undefined {
    if (this.persistence !== "localStorage") return undefined;
    return attempt(() => {
      const state = JSON.parse(localStorage.getItem(KEY) ?? "null") as State | null;
      return state && typeof state.anonymousId === "string" && state.sessionId ? state : undefined;
    });
  }

  private write(state: State): void {
    this.state = state;
    if (this.persistence === "localStorage")
      attempt(() => localStorage.setItem(KEY, JSON.stringify(state)));
  }
}

/** Storage can be missing, blocked or full; the ids then live in memory. */
function attempt<T>(action: () => T): T | undefined {
  try {
    return action();
  } catch {
    return undefined;
  }
}
