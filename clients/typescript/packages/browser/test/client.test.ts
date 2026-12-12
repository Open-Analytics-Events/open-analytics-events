// Step 4: ids, storage and beacons, with the browser's globals replaced.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OaeClient, type OaeClientOptions, type Report } from "../src/index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Message = Record<string, any>;
interface Sent {
  url: string;
  body: { batch: Message[]; writeKey?: string };
}

let stored: Map<string, string>;
let beacons: Sent[];
let fetched: Sent[];
let listeners: Map<string, () => void>;
let accept: boolean;
let now: number;

beforeEach(() => {
  stored = new Map();
  beacons = [];
  fetched = [];
  listeners = new Map();
  accept = true;
  now = Date.UTC(2026, 11, 11);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  });
  vi.stubGlobal("addEventListener", (type: string, task: () => void) => listeners.set(type, task));
  vi.stubGlobal("removeEventListener", (type: string) => listeners.delete(type));
  vi.stubGlobal("navigator", {
    userAgent: "test-agent",
    language: "en",
    sendBeacon: (url: string, body: string) => {
      if (accept) beacons.push({ url, body: JSON.parse(body) });
      return accept;
    },
  });
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    fetched.push({ url, body: JSON.parse(init.body) });
    return new Response('{"success":true}');
  });
});
afterEach(() => vi.unstubAllGlobals());

function client(options: Partial<OaeClientOptions> = {}) {
  const reports: Report[] = [];
  const instance = new OaeClient({
    url: "https://collect.example",
    writeKey: "test_key",
    flushIntervalMs: 60_000,
    consent: true,
    sources: { clock: () => now },
    onReport: (report) => reports.push(report),
    ...options,
  });
  return { instance, reports };
}

const sent = async (instance: OaeClient) => {
  await instance.flush();
  return fetched.flatMap((request) => request.body.batch);
};

describe("ids", () => {
  it("adds an anonymousId, a session and the page circumstances; identify is remembered", async () => {
    const { instance } = client();
    instance.track({ event: "a" });
    instance.identify({ userId: "user-1" });
    instance.track({ event: "b" });
    const [a, identify, b] = await sent(instance);
    expect(a!.anonymousId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    expect(a!.userId).toBeUndefined();
    expect(a!.context).toMatchObject({ userAgent: "test-agent", locale: "en" });
    expect(a!.context).not.toHaveProperty("ip");
    expect(identify!.userId).toBe("user-1");
    expect(b!.userId).toBe("user-1");
    expect(b!.anonymousId).toBe(a!.anonymousId);
    expect(b!.context.sessionId).toBe(a!.context.sessionId);
  });

  it("starts a new session after the idle time, and a new visitor on reset", async () => {
    const { instance } = client();
    instance.identify({ userId: "user-1" });
    now += 30 * 60_000;
    instance.page();
    now += 30 * 60_000 + 1;
    instance.page();
    instance.reset();
    instance.page();
    const [first, within, after, other] = await sent(instance);
    expect(within!.context.sessionId).toBe(first!.context.sessionId);
    expect(after!.context.sessionId).not.toBe(first!.context.sessionId);
    expect(other!.anonymousId).not.toBe(first!.anonymousId);
    expect(other!.context.sessionId).not.toBe(after!.context.sessionId);
    expect(other!.userId).toBeUndefined();
  });

  it("strips query strings and fragments from addresses, unless asked to keep them", async () => {
    vi.stubGlobal("location", {
      href: "https://shop.example/reset?token=made-up#part",
      pathname: "/reset",
      search: "?token=made-up",
    });
    vi.stubGlobal("document", { referrer: "https://mail.example/?user=made-up", title: "Reset" });
    const stripped = client().instance;
    stripped.page();
    const kept = client({ keepQueryString: true }).instance;
    kept.page();
    await kept.flush();
    const [page, full] = [...(await sent(stripped))].reverse();
    expect(page!.context.page).toEqual({
      path: "/reset",
      referrer: "https://mail.example/",
      title: "Reset",
      url: "https://shop.example/reset",
    });
    expect(full!.context.page).toMatchObject({
      url: "https://shop.example/reset?token=made-up#part",
      referrer: "https://mail.example/?user=made-up",
      search: "?token=made-up",
    });
  });

  it("can leave out what it observes", async () => {
    const { instance } = client({ autoContext: false });
    instance.page();
    const [page] = await sent(instance);
    expect(Object.keys(page!.context).sort()).toEqual(["library", "oae", "sessionId"]);
  });
});

describe("consent", () => {
  const KEY = "openanalyticsevents:identity";
  const storing = (options: Partial<OaeClientOptions> = {}) =>
    client({ persistence: "localStorage", ...options });

  it("sends, stores and reads nothing before consent", async () => {
    stored.set(KEY, "untouched");
    const read = vi.spyOn(localStorage, "getItem");
    const { instance, reports } = storing({ consent: undefined, flushIntervalMs: 0 });
    instance.identify({ userId: "user-1" });
    for (let i = 0; i < 25; i++) instance.page();
    await instance.flush();
    listeners.get("pagehide")!();
    expect(fetched).toEqual([]);
    expect(beacons).toEqual([]);
    expect(reports).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    expect(stored.get(KEY)).toBe("untouched");
  });

  it("sends what was held once consent is given, and stores the ids", async () => {
    const { instance, reports } = storing({ consent: undefined });
    instance.track({ event: "before" });
    instance.setConsent(true);
    instance.track({ event: "after" });
    const messages = await sent(instance);
    expect(messages.map((m) => m.event)).toEqual(["before", "after"]);
    expect(messages[1]!.anonymousId).toBe(messages[0]!.anonymousId);
    expect(reports.map((r) => r.code)).toEqual(["delivered", "delivered"]);
    expect(stored.has(KEY)).toBe(true);
  });

  it("drops what was held, and later calls, once refused", async () => {
    stored.set(KEY, "from an earlier page");
    const { instance, reports } = storing({ consent: undefined });
    instance.track({ event: "before" });
    instance.setConsent(false);
    instance.track({ event: "after" });
    await instance.flush();
    expect(fetched).toEqual([]);
    expect(reports.map((r) => r.code)).toEqual(["no_consent", "no_consent"]);
    expect(stored.size).toBe(0);
  });

  it("does not retry a request once consent is withdrawn", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));
    const { instance, reports } = storing();
    instance.track({ event: "a" });
    const flushed = instance.flush();
    instance.setConsent(false);
    await flushed;
    expect(reports.map((r) => r.code)).toEqual(["no_consent"]);
  });

  it("reports what is still held as closed when the client closes", async () => {
    const { instance, reports } = storing({ consent: undefined });
    instance.page();
    await instance.close();
    expect(reports.map((r) => r.code)).toEqual(["closed"]);
    expect(fetched).toEqual([]);
  });

  it("keeps the ids across pages for a visitor who consented", async () => {
    const first = storing();
    first.instance.identify({ userId: "user-1" });
    await first.instance.close();
    const second = storing();
    second.instance.page();
    await second.instance.close();
    const [identify, page] = fetched.flatMap((request) => request.body.batch);
    expect(page).toMatchObject({ anonymousId: identify!.anonymousId, userId: "user-1" });
    expect(page!.context.sessionId).toBe(identify!.context.sessionId);
  });

  it("works when storage is blocked", async () => {
    vi.stubGlobal("localStorage", undefined);
    const { instance } = storing();
    instance.page();
    expect(await sent(instance)).toHaveLength(1);
  });
});

describe("a page that goes away", () => {
  const big = { text: "x".repeat(30_000) };

  it("sends the queue as beacons under 64 KiB, with the key in the body", () => {
    const { instance, reports } = client();
    for (const event of ["a", "b", "c", "d", "e"]) instance.track({ event, properties: big });
    listeners.get("pagehide")!();
    expect(beacons.map((b) => b.body.batch.map((m) => m.event))).toEqual([
      ["a", "b"],
      ["c", "d"],
      ["e"],
    ]);
    for (const beacon of beacons) {
      expect(beacon.url).toBe("https://collect.example/v1/batch");
      expect(beacon.body.writeKey).toBe("test_key");
      expect(JSON.stringify(beacon.body).length).toBeLessThanOrEqual(64 * 1024);
    }
    expect(reports).toHaveLength(5);
    expect(reports.every((r) => r.code === "delivered" && r.detail === "sendBeacon")).toBe(true);
  });

  it("includes the request in flight, and reports each message once", async () => {
    const { instance, reports } = client();
    instance.track({ event: "a" });
    const flushed = instance.flush();
    listeners.get("pagehide")!();
    await flushed;
    await instance.close();
    expect(beacons).toHaveLength(1);
    expect(reports.map((r) => r.code)).toEqual(["delivered"]);
  });

  it("keeps what the browser refuses and sends it later", async () => {
    accept = false;
    const { instance, reports } = client();
    instance.track({ event: "a" });
    listeners.get("pagehide")!();
    expect(reports).toEqual([]);
    expect(await sent(instance)).toHaveLength(1);
    expect(reports.map((r) => r.code)).toEqual(["delivered"]);
  });
});
