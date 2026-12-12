import { Delivery, type DeliveryOptions } from "./delivery.ts";
import { buildMessage, type Stamp } from "./message.ts";
import { defaultSources } from "./sources.ts";
import type { Transport } from "./transport.ts";
import type {
  AliasFields,
  CallType,
  GroupFields,
  IdentifyFields,
  PageFields,
  ScreenFields,
  Sources,
  TrackFields,
} from "./types.ts";

export interface ClientOptions extends DeliveryOptions {
  transport: Transport;
  sources?: Partial<Sources>;
  /** The ids the library adds to a call that has none, read at each call. */
  identity?: () => Pick<Stamp, "anonymousId" | "userId" | "sessionId">;
  /** Circumstances the library observes, read at each call. */
  context?: () => Record<string, unknown>;
  traceparent?: () => string | undefined;
}

/** The six calls. They never throw: every outcome arrives through `onReport`. */
export class Client {
  private readonly sources: Sources;
  protected readonly delivery: Delivery;

  private readonly options: ClientOptions;

  constructor(options: ClientOptions) {
    this.options = options;
    this.sources = { ...defaultSources, ...options.sources };
    this.delivery = new Delivery(options.transport, this.sources, options);
  }

  identify(fields: IdentifyFields = {}): void {
    this.call("identify", fields);
  }
  track(fields: TrackFields): void {
    this.call("track", fields);
  }
  page(fields: PageFields = {}): void {
    this.call("page", fields);
  }
  screen(fields: ScreenFields = {}): void {
    this.call("screen", fields);
  }
  group(fields: GroupFields): void {
    this.call("group", fields);
  }
  alias(fields: AliasFields): void {
    this.call("alias", fields);
  }

  flush(): Promise<void> {
    return this.delivery.flush();
  }
  close(): Promise<void> {
    return this.delivery.close();
  }

  private call(type: CallType, fields: object): void {
    const messageId = this.sources.ids();
    this.delivery.add(
      messageId,
      buildMessage(type, fields, {
        messageId,
        now: this.sources.clock(),
        ...safely(this.options.identity),
        context: safely(this.options.context),
        traceparent: safely(this.options.traceparent),
      }),
    );
  }
}

/** A provider written by the application must not make a call throw. */
function safely<T>(provider: (() => T) | undefined): T | undefined {
  try {
    return provider?.();
  } catch {
    return undefined;
  }
}
