import { createHmac } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadRegistry, lockRegistry } from "@openanalyticsevents/server-registry";
import type { OaeCloudEvent } from "@openanalyticsevents/server-core";
import {
  applyPrivacy,
  createCollectorApp,
  type PiiAction,
  type Sink,
  type SourceConfig,
} from "../src/index.ts";
import { send } from "./helpers.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const EXAMPLE_REGISTRY = join(REPO_ROOT, "registry");
const TMP_BASE = join(REPO_ROOT, "work/tmp/collector-privacy-test");
const WRITE_KEY = "wk_privacy_test";
const PII_SECRET = "test-pii-secret";
const createdDirs: string[] = [];

function basicAuth(): string {
  return `Basic ${Buffer.from(`${WRITE_KEY}:`, "utf8").toString("base64")}`;
}

function privacyRegistry(consentCategory?: string): string {
  mkdirSync(TMP_BASE, { recursive: true });
  const dir = mkdtempSync(`${TMP_BASE}/registry-`);
  createdDirs.push(dir);
  cpSync(EXAMPLE_REGISTRY, dir, { recursive: true });
  const path = join(dir, "events/track/order_completed/2.0.0.schema.json");
  const schema = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  const dataProperties = (schema.properties as Record<string, Record<string, unknown>>).properties!;
  (dataProperties.properties as Record<string, unknown>).contact = {
    type: "string",
    "x-oae-pii": "direct",
  };
  if (consentCategory !== undefined) schema["x-oae-consent"] = consentCategory;
  writeFileSync(path, JSON.stringify(schema, null, 2));
  rmSync(join(dir, "registry.lock"), { force: true });
  lockRegistry(dir);
  return dir;
}

function source(action: PiiAction = "hash", dlqOnReject = false): SourceConfig {
  return {
    id: "web-main",
    writeKey: WRITE_KEY,
    allowedOrigins: [],
    unplannedMode: "reject",
    piiAction: action,
    keepIp: false,
    dlqOnReject,
  };
}

function capturingSink(name: string, events: unknown[], deadLetter = false): Sink {
  return {
    name,
    required: true,
    deadLetter,
    async publish(batch) {
      events.push(...batch);
    },
    close() {
      return Promise.resolve();
    },
  };
}

function appFor(
  registryDir: string,
  events: unknown[],
  action: PiiAction = "hash",
  dlqEvents?: unknown[],
) {
  const sinks = [capturingSink("main", events)];
  if (dlqEvents) sinks.push(capturingSink("dlq", dlqEvents, true));
  return createCollectorApp({
    registry: loadRegistry(registryDir),
    sources: [source(action, dlqEvents !== undefined)],
    sinks,
    partitionSecret: "test-partition-secret",
    piiSecret: PII_SECRET,
  });
}

async function post(app: ReturnType<typeof createCollectorApp>, url: string, payload: unknown) {
  return send(app, {
    method: "POST",
    url,
    headers: { authorization: basicAuth(), "content-type": "application/json" },
    payload: JSON.stringify(payload),
  });
}

function orderCompleted(contact = "person@example.test"): {
  type: "track";
  userId: string;
  event: string;
  properties: {
    order_id: string;
    revenue: number;
    currency: string;
    item_count: number;
    contact: string;
  };
  context?: Record<string, unknown>;
  traits?: Record<string, unknown>;
} {
  return {
    type: "track",
    userId: "u_1",
    event: "Order Completed",
    properties: {
      order_id: "o_1",
      revenue: 10,
      currency: "EUR",
      item_count: 1,
      contact,
    },
  };
}

function hash(value: string): string {
  return createHmac("sha256", PII_SECRET).update(value).digest("hex");
}

afterEach(() => {
  while (createdDirs.length > 0) rmSync(createdDirs.pop()!, { recursive: true, force: true });
});

describe("C14: privacy controls", () => {
  it("hashes, drops, or allows annotated direct properties after validation", async () => {
    const registry = privacyRegistry();
    for (const action of ["hash", "drop", "allow"] as const) {
      const events: OaeCloudEvent[] = [];
      const app = appFor(registry, events, action);
      try {
        const res = await post(app, "/v1/track", orderCompleted());
        expect(res.statusCode).toBe(200);
        const properties = events[0]!.data.properties!;
        if (action === "hash") expect(properties.contact).toBe(hash("person@example.test"));
        if (action === "drop") expect(properties).not.toHaveProperty("contact");
        if (action === "allow") expect(properties.contact).toBe("person@example.test");
      } finally {
        await app.close();
      }
    }
  });

  it("applies pii_action to every standard identifier trait and drops non-string values when hashing", async () => {
    const identifiers = {
      address: { city: "Amsterdam" },
      email: "person@example.test",
      firstName: "Ada",
      id: "internal-id",
      lastName: "Lovelace",
      name: "Ada Lovelace",
      phone: "+31201234567",
      username: "ada",
      website: "https://example.test/ada",
    };
    for (const action of ["hash", "drop", "allow"] as const) {
      const events: OaeCloudEvent[] = [];
      const app = appFor(privacyRegistry(), events, action);
      try {
        const res = await post(app, "/v1/identify", {
          type: "identify",
          userId: "u_1",
          traits: { ...identifiers, age: 42, customIdentifier: "custom-value" },
        });
        expect(res.statusCode).toBe(200);
        const traits = events[0]!.data.traits!;
        for (const [name, value] of Object.entries(identifiers)) {
          if (action === "drop" || (action === "hash" && typeof value !== "string")) {
            expect(traits).not.toHaveProperty(name);
          } else if (action === "hash") {
            expect(traits[name]).toBe(hash(value as string));
          } else {
            expect(traits[name]).toEqual(value);
          }
        }
        expect(traits.age).toBe(42);
        expect(traits.customIdentifier).toBe("custom-value");
      } finally {
        await app.close();
      }
    }
  });

  it("consent drops planned events with 200 and writes nothing to main or dead-letter sinks", async () => {
    const registry = privacyRegistry("analytics");
    const events: unknown[] = [];
    const dlqEvents: unknown[] = [];
    const app = appFor(registry, events, "hash", dlqEvents);
    try {
      for (const consent of [undefined, false]) {
        const message = orderCompleted();
        if (consent !== undefined) message.context = { consent: { analytics: consent } };
        const res = await post(app, "/v1/track", message);
        expect(res.statusCode).toBe(200);
      }
      expect(events).toHaveLength(0);
      expect(dlqEvents).toHaveLength(0);
      expect(app.stats.consentDropped).toBe(2);

      const accepted = orderCompleted();
      accepted.context = { consent: { analytics: true } };
      expect((await post(app, "/v1/track", accepted)).statusCode).toBe(200);
      expect(events).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it("dead-letters a schema rejection only after consent and privacy processing", async () => {
    const registry = privacyRegistry();
    const events: unknown[] = [];
    const dlqEvents: OaeCloudEvent[] = [];
    const app = appFor(registry, events, "hash", dlqEvents);
    try {
      const message = orderCompleted();
      message.properties.revenue = -1;
      const res = await post(app, "/v1/track", message);
      expect(res.statusCode).toBe(422);
      expect(res.json().code).toBe("schema_violation");
      expect(events).toHaveLength(0);
      expect(dlqEvents).toHaveLength(1);
      expect((dlqEvents[0] as OaeCloudEvent & { dlqreason: string }).dlqreason).toBe(
        "schema_violation",
      );
      expect(dlqEvents[0]!.data.properties!.contact).toBe(hash("person@example.test"));
    } finally {
      await app.close();
    }
  });

  it("does not dead-letter a consent-dropped rejection and applies privacy independently to batch items", async () => {
    const registry = privacyRegistry("analytics");
    const events: OaeCloudEvent[] = [];
    const dlqEvents: OaeCloudEvent[] = [];
    const app = appFor(registry, events, "drop", dlqEvents);
    try {
      const rejected = orderCompleted("reject@example.test");
      rejected.properties.revenue = -1;
      rejected.context = { consent: { analytics: true } };
      const consentDropped = orderCompleted("consent@example.test");
      consentDropped.context = { consent: { analytics: false } };
      const accepted = orderCompleted("accept@example.test");
      accepted.context = { consent: { analytics: true } };
      const res = await post(app, "/v1/batch", {
        batch: [rejected, consentDropped, accepted],
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().rejected).toEqual([{ index: 0, code: "schema_violation" }]);
      expect(events).toHaveLength(1);
      expect(events[0]!.data.properties!).not.toHaveProperty("contact");
      expect(dlqEvents).toHaveLength(1);
      expect(dlqEvents[0]!.data.properties!).not.toHaveProperty("contact");
    } finally {
      await app.close();
    }
  });
});

describe("privacy edge cases", () => {
  it("applies the rules of every usable major to a rejected event", async () => {
    // `contact` is direct in 2.0.0 only as built by the helper; make it direct in 1.0.0 only.
    const registry = privacyRegistry();
    const dir = join(registry, "events/track/order_completed");
    const newest = JSON.parse(readFileSync(join(dir, "2.0.0.schema.json"), "utf8"));
    delete newest.properties.properties.properties.contact;
    writeFileSync(join(dir, "2.0.0.schema.json"), JSON.stringify(newest));
    const older = JSON.parse(readFileSync(join(dir, "1.0.0.schema.json"), "utf8"));
    older.properties.properties.properties.contact = {
      type: "string",
      "x-oae-pii": "direct",
    };
    older["x-oae-consent"] = "marketing";
    writeFileSync(join(dir, "1.0.0.schema.json"), JSON.stringify(older));
    rmSync(join(registry, "registry.lock"), { force: true });
    lockRegistry(registry);

    const events: OaeCloudEvent[] = [];
    const dead: OaeCloudEvent[] = [];
    const app = appFor(registry, events, "hash", dead);
    try {
      const invalid = orderCompleted();
      invalid.properties.revenue = -1;
      expect((await post(app, "/v1/track", invalid)).statusCode).toBe(200);
      expect(dead).toHaveLength(0);

      invalid.context = { consent: { marketing: true } };
      expect((await post(app, "/v1/track", invalid)).statusCode).toBe(422);
      expect(dead[0]!.data.properties!.contact).toBe(hash("person@example.test"));
    } finally {
      await app.close();
    }
  });

  it("removes a container it cannot check key by key", () => {
    const event = {
      type: "com.example.identify.v1",
      data: {
        receivedAt: "2026-01-01T00:00:00.000Z",
        traits: "person@example.test",
      },
    } as unknown as OaeCloudEvent;
    const result = applyPrivacy(
      event,
      { consentCategories: [], directProperties: [] },
      "hash",
      PII_SECRET,
    );
    expect(result.publish && "traits" in result.cloudEvent.data).toBe(false);
  });

  it("leaves the traits of a track event named identify alone", async () => {
    const event = {
      type: "com.example.identify.v1",
      eventname: "identify",
      data: {
        receivedAt: "2026-01-01T00:00:00.000Z",
        traits: { name: "kept" },
      },
    } as unknown as OaeCloudEvent;
    const result = applyPrivacy(
      event,
      { consentCategories: [], directProperties: [] },
      "drop",
      PII_SECRET,
    );
    expect(result.publish && result.cloudEvent.data.traits).toEqual({
      name: "kept",
    });
  });

  it("refuses to start or reload into hashing without a secret", () => {
    const base = {
      registry: loadRegistry(EXAMPLE_REGISTRY),
      partitionSecret: "test-partition-secret",
    };
    expect(() => createCollectorApp({ ...base, sources: [source("hash")] })).toThrow(
      "OAE_PII_SECRET",
    );
    const app = createCollectorApp({ ...base, sources: [source("drop")] });
    expect(() => app.reload({ sources: [source("hash")] })).toThrow("OAE_PII_SECRET");
  });
});

describe("identifier traits repeated in context.traits", () => {
  const traits = { email: "person@example.test", address: { city: "Amsterdam" }, tier: "gold" };

  it("follow pii_action on every call, and other keys pass through", async () => {
    for (const [action, expected] of [
      ["hash", { email: hash("person@example.test"), tier: "gold" }],
      ["drop", { tier: "gold" }],
      ["allow", traits],
    ] as const) {
      const events: OaeCloudEvent[] = [];
      const app = appFor(privacyRegistry(), events, action);
      try {
        const track = { ...orderCompleted(), context: { traits, locale: "nl" } };
        expect((await post(app, "/v1/track", track)).statusCode).toBe(200);
        const page = { type: "page", userId: "u_1", context: { traits } };
        expect((await post(app, "/v1/batch", { batch: [page] })).statusCode).toBe(200);
        expect(events.map((event) => event.data.context?.traits)).toEqual([expected, expected]);
        expect(events[0]!.data.context?.locale).toBe("nl");
      } finally {
        await app.close();
      }
    }
  });

  it("are removed altogether when they are not an object", async () => {
    const events: OaeCloudEvent[] = [];
    const app = appFor(EXAMPLE_REGISTRY, events, "hash");
    try {
      const page = { type: "page", userId: "u_1", context: { traits: "person@example.test" } };
      expect((await post(app, "/v1/page", page)).statusCode).toBe(200);
      expect(JSON.stringify(events[0])).not.toContain("person@example.test");
    } finally {
      await app.close();
    }
  });
});

interface SharedPrivacyCase {
  id: string;
  piiAction: PiiAction;
  unplannedMode: "allow" | "reject" | "quarantine";
  path: string;
  body: Record<string, unknown>;
  expect: {
    status: number;
    consentDropped: number;
    events: Record<string, unknown>[];
    deadLetters: Record<string, unknown>[];
  };
}

function stripTime(event: unknown): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(event)) as Record<string, unknown>;
  delete copy.time;
  if (copy.data && typeof copy.data === "object") {
    delete (copy.data as Record<string, unknown>).receivedAt;
  }
  return copy;
}

describe("shared privacy fixtures", () => {
  it("produce the expected CloudEvents for hash, drop, allow, consent, and DLQ", async () => {
    const fixtureDir = join(REPO_ROOT, "server/fixtures/privacy");
    const fixture = JSON.parse(readFileSync(join(fixtureDir, "cases.json"), "utf8")) as {
      config: {
        sourceId: string;
        writeKey: string;
        partitionSecret: string;
        piiSecret: string;
      };
      cases: SharedPrivacyCase[];
    };
    const registry = loadRegistry(join(fixtureDir, "registry"));
    const auth = `Basic ${Buffer.from(`${fixture.config.writeKey}:`, "utf8").toString("base64")}`;

    for (const testCase of fixture.cases) {
      const events: unknown[] = [];
      const deadLetters: unknown[] = [];
      const app = createCollectorApp({
        registry,
        sources: [
          {
            id: fixture.config.sourceId,
            writeKey: fixture.config.writeKey,
            allowedOrigins: [],
            unplannedMode: testCase.unplannedMode,
            piiAction: testCase.piiAction,
            keepIp: false,
            dlqOnReject: false,
          },
        ],
        sinks: [capturingSink("main", events), capturingSink("dlq", deadLetters, true)],
        partitionSecret: fixture.config.partitionSecret,
        piiSecret: fixture.config.piiSecret,
      });
      try {
        const res = await send(app, {
          method: "POST",
          url: testCase.path,
          headers: { authorization: auth, "content-type": "application/json" },
          payload: JSON.stringify(testCase.body),
        });
        expect(res.statusCode, testCase.id).toBe(testCase.expect.status);
        expect(app.stats.consentDropped, testCase.id).toBe(testCase.expect.consentDropped);
        expect(events.map(stripTime), `${testCase.id} events`).toEqual(testCase.expect.events);
        expect(deadLetters.map(stripTime), `${testCase.id} deadLetters`).toEqual(
          testCase.expect.deadLetters,
        );
      } finally {
        await app.close();
      }
    }
  });
});
