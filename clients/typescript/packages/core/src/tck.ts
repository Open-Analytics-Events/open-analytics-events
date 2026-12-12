// The adapter contract of the TCK (spec/tck/README.md), for the adapters of the TypeScript clients.
import type { Report } from "./delivery.ts";
import type { HttpJsonOptions, HttpRequest, HttpResponse, HttpSend } from "./http.ts";
import type { Sources } from "./types.ts";

export interface TckConfig extends Partial<HttpJsonOptions> {
  anonymousId?: string;
  sessionId?: string;
  [option: string]: unknown;
}

export interface TckTransport {
  send(request: HttpRequest): Promise<HttpResponse | { error: string }>;
}

export type TckClient = Record<
  "identify" | "track" | "page" | "screen" | "group" | "alias",
  (fields: never) => void
> & { flush(): Promise<void>; close(): Promise<void> };

export type CreateTckClient = (
  config: TckConfig,
  sources: Sources,
  transport: TckTransport,
  onReport: (report: Report) => void,
) => TckClient;

/** The runner's transport as the library's `HttpSend`: an `error` answer is a network error. */
export function tckSend(transport: TckTransport): HttpSend {
  return async (request) => {
    const response = await transport.send(request);
    if ("error" in response) throw new Error(response.error);
    return response;
  };
}
