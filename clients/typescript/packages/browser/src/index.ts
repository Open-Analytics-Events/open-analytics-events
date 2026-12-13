import {
  Client,
  type ClientOptions,
  defaultSources,
  type DeliveryOptions,
  fetchSend,
  type HttpJsonOptions,
  HttpJsonTransport,
  type HttpRequest,
  type IdentifyFields,
  type Sources,
  type Transport,
} from "@openanalyticsevents/core";
import { Identity, type Persistence } from "./identity.ts";

export type {
  AliasFields,
  GroupFields,
  IdentifyFields,
  PageFields,
  Report,
  ReportCode,
  ScreenFields,
  TrackFields,
  Transport,
} from "@openanalyticsevents/core";
export type { Persistence } from "./identity.ts";

export interface OaeClientOptions extends Omit<DeliveryOptions, "consent">, HttpJsonOptions {
  /**
   * The visitor's answer, when the application already has it. Unset: calls are held in memory until
   * `setConsent`. `true`: send. `false`: drop.
   */
  consent?: boolean;
  /** The receiver's base address, such as `https://collect.example`. */
  url: string;
  /** Where the ids are kept once there is consent (default `memory`). */
  persistence?: Persistence;
  /** The anonymousId to start with, when the application has its own. */
  anonymousId?: string;
  /** Replaces the library's sessions. */
  sessionId?: () => string | undefined;
  /** Idle time after which a new session starts (default 30 minutes). */
  sessionTimeoutMs?: number;
  /** Add the page address and title, referrer, user agent, locale and time zone (default true). */
  autoContext?: boolean;
  /** Keep the query string and fragment of the page address and referrer (default false). */
  keepQueryString?: boolean;
  context?: ClientOptions["context"];
  traceparent?: ClientOptions["traceparent"];
  /** How long one request may take. */
  requestTimeoutMs?: number;
  /** Replaces HTTP/JSON with another binding; nothing is then sent when the page goes away. */
  transport?: Transport;
  /** The clock, ids, jitter and timers; replaced in tests. */
  sources?: Partial<Sources>;
}

const LIBRARY = { name: "@openanalyticsevents/browser", version: "0.2.0" };

/** The most a page may have waiting in beacons. */
const BEACON_BYTES = 64 * 1024;

/**
 * The client for web pages. Only explicit calls are sent, and nothing is sent or stored before consent.
 * `identify` is remembered until `reset`.
 * When the page goes away, what is still queued is sent with `navigator.sendBeacon`.
 */
export class OaeClient extends Client {
  private readonly ids: Identity;
  private onPageHide: (() => void) | undefined;
  private readonly persistence: Persistence;

  constructor(options: OaeClientOptions) {
    const clock = options.sources?.clock ?? defaultSources.clock;
    const ids = new Identity(clock, options.sessionTimeoutMs ?? 30 * 60_000, options.anonymousId);
    const { persistence = "memory", consent } = options;
    if (consent === true) ids.setPersistence(persistence);
    if (consent === false) ids.forget();
    const { autoContext = true, keepQueryString = false } = options;
    super({
      ...options,
      consent: consent === undefined ? "pending" : consent ? "granted" : "refused",
      transport:
        options.transport ??
        new HttpJsonTransport(options, fetchSend(options.url, options.requestTimeoutMs)),
      identity: () => {
        const { anonymousId, userId, sessionId } = ids.use();
        return {
          anonymousId,
          userId,
          sessionId: options.sessionId ? options.sessionId() : sessionId,
        };
      },
      context: () => ({
        library: LIBRARY,
        ...(autoContext ? observed(keepQueryString) : {}),
        ...options.context?.(),
      }),
    });
    this.ids = ids;
    this.persistence = persistence;
    if (!options.transport) this.sendOnPageHide(options);
  }

  override identify(fields: IdentifyFields = {}): void {
    if (typeof fields.userId === "string" && fields.userId) this.ids.remember(fields.userId);
    super.identify(fields);
  }

  /** Forgets the visitor, as at sign-out: a new anonymousId and session, no userId. */
  reset(): void {
    this.ids.reset();
  }

  /**
   * The visitor's answer. `true` sends what was held and, with `persistence: "localStorage"`, stores
   * the ids. `false` drops what was held and erases the stored ids.
   */
  setConsent(granted: boolean): void {
    if (granted) this.ids.setPersistence(this.persistence);
    else this.ids.forget();
    this.delivery.setConsent(granted);
  }

  override close(): Promise<void> {
    if (this.onPageHide) globalThis.removeEventListener?.("pagehide", this.onPageHide);
    return super.close();
  }

  private sendOnPageHide({ url, writeKey }: OaeClientOptions): void {
    // A beacon cannot set headers: the key goes in the body, as text/plain to avoid a preflight.
    const beacon = new HttpJsonTransport(
      { writeKey, auth: "body", contentType: "text/plain" },
      () => Promise.reject(new Error("beacons are not sent this way")),
    );
    const address = url.replace(/\/+$/, "");
    const send = ({ path, body }: HttpRequest) => {
      try {
        return navigator.sendBeacon(address + path, body);
      } catch {
        return false;
      }
    };
    this.onPageHide = () => this.delivery.handOver(beacon, BEACON_BYTES, send, "sendBeacon");
    globalThis.addEventListener?.("pagehide", this.onPageHide);
  }
}

/** An address without its query string and fragment, which can carry tokens or personal data. */
const bare = (address: string) => address.split(/[?#]/, 1)[0]!;

/** What the page can tell about itself. Each can be personal data; `autoContext: false` omits all. */
function observed(keepQueryString: boolean): Record<string, unknown> {
  const context: Record<string, unknown> = {};
  if (typeof location !== "undefined" && typeof document !== "undefined") {
    context.page = {
      path: location.pathname,
      referrer: keepQueryString ? document.referrer : bare(document.referrer),
      ...(keepQueryString ? { search: location.search } : {}),
      title: document.title,
      url: keepQueryString ? location.href : bare(location.href),
    };
  }
  if (typeof navigator !== "undefined") {
    context.userAgent = navigator.userAgent;
    context.locale = navigator.language;
  }
  context.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return context;
}
