import type { HttpSend } from "./http.ts";

// fetch exists in every runtime we target, but not in the ES2022 types the core compiles against.
const web = globalThis as unknown as {
  fetch(
    url: string,
    init: Record<string, unknown>,
  ): Promise<{
    status: number;
    headers: { forEach(each: (value: string, key: string) => void): void };
    text(): Promise<string>;
  }>;
  AbortSignal: { timeout(ms: number): unknown };
};

/** Sends the binding's requests to the receiver at `url`, giving up on one after `timeoutMs`. */
export function fetchSend(url: string, timeoutMs = 10_000): HttpSend {
  const base = url.replace(/\/+$/, "");
  return async ({ path, ...request }) => {
    const response = await web.fetch(base + path, {
      ...request,
      // A redirect is not followed: it could carry the write key to another origin.
      redirect: "manual",
      signal: web.AbortSignal.timeout(timeoutMs),
    });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => (headers[key] = value));
    return { status: response.status, headers, body: await response.text() };
  };
}
