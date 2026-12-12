// Reads the TCK and runs its client cases against a client on a virtual clock.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Client,
  type CreateTckClient,
  type DeliveryOptions,
  type HttpRequest,
  type HttpResponse,
  HttpJsonTransport,
  type Report,
  tckSend,
} from "../src/index.ts";

const TCK = join(dirname(fileURLToPath(import.meta.url)), "../../../../../spec/tck");
const read = <T>(path: string) => JSON.parse(readFileSync(join(TCK, path), "utf8")) as T;
const cases = <T>(dir: string) =>
  readdirSync(join(TCK, dir))
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => read<T>(`${dir}/${name}`));

type Fields = Record<string, unknown>;

export interface MessageCase {
  id: string;
  schema: string;
  message: Fields & { type: string };
  valid: boolean;
  reason?: { rule: string; pointer: string };
}

export interface ClientCase {
  id: string;
  start: string;
  ids: string[];
  random?: number[];
  config: DeliveryOptions & {
    writeKey?: string;
    auth?: "basic" | "body";
    contentType?: "application/json" | "text/plain";
    anonymousId?: string;
    sessionId?: string;
  };
  steps: Fields[];
  expect: { requests: Fields[]; reports: unknown[]; browserUserIds?: Record<string, string> };
}

export const defaults = read<{ defaults: Record<string, string> }>("tck.json").defaults;
export const messageCases = () => cases<MessageCase>("messages");
export const clientCases = () => cases<ClientCase>("client/cases");

const CALLS = ["identify", "track", "page", "screen", "group", "alias"] as const;

/** The core on its own, which is how the delivery rules are first judged. */
const createCoreClient: CreateTckClient = (config, sources, transport, onReport) => {
  const { writeKey = defaults.writeKey!, anonymousId, sessionId, ...options } = config;
  return new Client({
    ...options,
    transport: new HttpJsonTransport({ ...options, writeKey }, tckSend(transport)),
    sources,
    identity: () => ({ anonymousId, sessionId }),
    onReport,
  });
};

export async function runCase(c: ClientCase, createClient = createCoreClient) {
  const start = Date.parse(c.start);
  let now = start;
  let tasks: { at: number; task: () => void }[] = [];
  const requests: Fields[] = [];
  const reports: (Report & { atMs: number })[] = [];
  type Response = HttpResponse | { error: string };
  const attempts: { request: HttpRequest; answer?: Response }[] = [];
  const waiting: ((response: Response) => void)[] = [];
  let pendingFlushes = 0;
  const ids = [...c.ids];
  const random = [...(c.random ?? [0.5])];
  const writeKey = c.config.writeKey ?? defaults.writeKey!;

  const send = (request: HttpRequest) => {
    const body = JSON.parse(request.body) as Fields;
    const basic = `Basic ${Buffer.from(`${writeKey}:`).toString("base64")}`;
    const header = request.headers.Authorization;
    requests.push({
      atMs: now - start,
      method: request.method,
      path: request.path,
      auth:
        header === basic && !("writeKey" in body)
          ? "basic"
          : header === undefined && body.writeKey === writeKey
            ? "body"
            : "wrong",
      contentType: request.headers["Content-Type"],
      body,
    });
    const attempt: (typeof attempts)[number] = { request };
    attempts.push(attempt);
    return new Promise<Response>((resolve) =>
      waiting.push((answer) => {
        attempt.answer = answer;
        resolve(answer);
      }),
    );
  };

  const client = createClient(
    {
      ...c.config,
      anonymousId: c.config.anonymousId ?? defaults.anonymousId!,
      sessionId: c.config.sessionId ?? defaults.sessionId!,
    },
    {
      clock: () => now,
      ids: () => ids.shift()!,
      random: () => (random.length > 1 ? random.shift()! : random[0]!),
      schedule: (delayMs, task) => {
        const entry = { at: now + delayMs, task };
        tasks.push(entry);
        return () => {
          tasks = tasks.filter((t) => t !== entry);
        };
      },
    },
    { send },
    ({ code, messageId }) => reports.push({ atMs: now - start, code, messageId }),
  );

  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const next = (end: number) => tasks.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
  const run = (entry: { at: number; task: () => void }) => {
    tasks = tasks.filter((t) => t !== entry);
    now = entry.at;
    entry.task();
  };
  let closed: boolean | undefined;

  for (const step of c.steps) {
    const call = CALLS.find((name) => name in step);
    if (call) client[call](step[call] as never);
    else if ("advanceMs" in step) {
      const end = now + (step.advanceMs as number);
      for (let entry = next(end); entry; entry = next(end)) {
        run(entry);
        await settle();
      }
      now = end;
    } else if ("respond" in step) {
      const answer = waiting.shift();
      if (!answer) throw new Error(`${c.id}: respond without a request waiting`);
      answer(step.respond as HttpResponse);
    } else if ("flush" in step) {
      pendingFlushes++;
      void client.flush().then(() => {
        pendingFlushes--;
      });
    } else if ("close" in step) {
      closed = false;
      void client.close().then(() => (closed = true));
      await settle();
      // "close: time advances until it resolves", unless a later step answers the request.
      while (!closed && waiting.length === 0 && next(Infinity)) {
        run(next(Infinity)!);
        await settle();
      }
    }
    await settle();
  }
  return {
    requests,
    reports,
    closed,
    attempts,
    pending: waiting.length + tasks.length + pendingFlushes,
  };
}
