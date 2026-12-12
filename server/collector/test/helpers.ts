import type { CollectorApp, CollectorHandler } from "../src/contract.ts";

export interface SendRequest {
  readonly method: string;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly payload?: string | Buffer;
  readonly remoteAddress?: string;
}

export interface SendResponse {
  readonly statusCode: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly rawBody: Buffer;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json<T = any>(): T;
}

export async function send(
  target: Pick<CollectorApp, "handle"> | CollectorHandler,
  request: SendRequest,
): Promise<SendResponse> {
  const handle = typeof target === "function" ? target : target.handle;
  const body =
    request.payload === undefined
      ? Buffer.alloc(0)
      : Buffer.isBuffer(request.payload)
        ? request.payload
        : Buffer.from(request.payload, "utf8");

  const res = await handle({
    method: request.method,
    path: request.url,
    headers: request.headers ?? {},
    body,
    ...(request.remoteAddress !== undefined ? { remoteAddress: request.remoteAddress } : {}),
  });

  const text = res.body.toString("utf8");
  return {
    statusCode: res.status,
    headers: res.headers,
    body: text,
    rawBody: res.body,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    json<T = any>(): T {
      return JSON.parse(text) as T;
    },
  };
}
