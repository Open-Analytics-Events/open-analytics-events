import { v7 } from "uuid";
import type { Sources } from "./types.ts";

// Timers exist in every runtime we target, but not in the ES2022 types the core compiles against.
const timers = globalThis as unknown as {
  setTimeout(task: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
};

export const defaultSources: Sources = {
  clock: () => Date.now(),
  ids: () => v7(),
  random: () => Math.random(),
  schedule: (delayMs, task) => {
    const handle = timers.setTimeout(task, delayMs);
    return () => timers.clearTimeout(handle);
  },
};
