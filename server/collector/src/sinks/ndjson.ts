import { constants } from "node:fs";
import { access, appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { stringifyJsonLossless, type OaeCloudEvent } from "@openanalyticsevents/server-core";
import type { Sink } from "../types.ts";

export interface NdjsonSinkOptions {
  readonly name: string;
  readonly path: string;
  readonly required?: boolean;
  readonly deadLetter?: boolean;
}

/**
 * NDJSON sink: writes one CloudEvent JSON object per line to a file (or stdout when path is "-" / "stdout").
 */
export function createNdjsonSink(options: NdjsonSinkOptions): Sink {
  const isStdout = options.path === "-" || options.path === "stdout";
  return {
    name: options.name,
    required: options.required ?? true,
    deadLetter: options.deadLetter ?? false,
    async publish(events: readonly OaeCloudEvent[]): Promise<void> {
      if (events.length === 0) return;
      const lines = `${events.map((e) => stringifyJsonLossless(e)).join("\n")}\n`;
      if (isStdout) {
        process.stdout.write(lines);
        return;
      }
      await mkdir(dirname(options.path), { recursive: true });
      await appendFile(options.path, lines, "utf8");
    },
    async checkReady(): Promise<void> {
      if (isStdout) return;
      const dir = dirname(options.path);
      await access(dir, constants.W_OK);
    },
    close(): Promise<void> {
      return Promise.resolve();
    },
  };
}
