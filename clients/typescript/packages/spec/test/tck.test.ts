import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AnySchema, ValidateFunction } from "ajv";
import { describe, expect, it } from "vitest";
import {
  INGEST,
  MESSAGES,
  SPEC,
  TCK,
  type Json,
  compileSchema,
  jsonDir,
  object,
  readJson,
  specMarkdown,
  validate,
} from "./format";
import { runClientCase, type Step } from "./reference-client";

const CLIENT = join(TCK, "client");
const CASES = join(CLIENT, "cases");
const RECEIVER = join(TCK, "receiver");
const RECEIVER_CASES = join(RECEIVER, "cases");
const KIT = object(readJson(join(TCK, "tck.json")));
const { anonymousId: ANONYMOUS, sessionId: SESSION } = object(KIT.defaults!) as {
  anonymousId: string;
  sessionId: string;
};
const GAPS = (readJson(join(TCK, "gaps.json")) as { rule: string; reason: string }[]).map(
  (gap) => gap,
);

/** Every rule id the model and the binding name. They all need a case or a gap: a rule without "MUST" on its own
 * line still states a requirement (the delivery options, the shape of `rejected[]`), and skipping it would leave it untested. */
function formatRules(): Set<string> {
  const rules = new Set<string>();
  for (const { file, text } of specMarkdown()) {
    if (!/spec\/(model|bindings\/[^/]+|mappings\/cloudevents)\.md$/.test(file)) continue;
    for (const m of text.matchAll(/`((?:CE|[MB])-[a-z0-9-]+)`/g)) rules.add(m[1]!);
  }
  return rules;
}

/** Compiles a schema of the kit; `rewrite` adapts references that are relative to spec/ in the published file. */
function caseValidator(
  file: string,
  rewrite: (schema: Record<string, Json>) => void,
): ValidateFunction {
  const schema: Record<string, Json> = object(readJson(file));
  rewrite(schema);
  return compileSchema(schema as unknown as AnySchema);
}

describe("the TCK's own files", () => {
  it("tck.json names versions and the places of its parts", () => {
    expect(KIT.tckVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(KIT.specVersion).toBe(KIT.formatVersion);
    expect(KIT.formatVersion).toBe("1.0");
    expect(KIT.messageCases).toBe("messages/*.json");
    expect(KIT.clientCases).toBe("client/cases/*.json");
    expect(KIT.receiverCases).toBe("receiver/cases/*.json");
    expect(KIT.receiverConfig).toBe("receiver/config.json");
    expect(KIT.gaps).toBe("gaps.json");
  });

  it("message cases follow message-case.schema.json", () => {
    const check = caseValidator(join(TCK, "message-case.schema.json"), () => undefined);
    for (const [name, data] of jsonDir(MESSAGES)) {
      expect(check(data), `${name}: ${JSON.stringify(check.errors)}`).toBe(true);
    }
  });

  it("client cases follow client/case.schema.json, whose body is the batch schema", () => {
    // The published schema refers to the ingest schemas relative to spec/; here they are registered by file name.
    const check = caseValidator(join(CLIENT, "case.schema.json"), (schema) => {
      const defs = object(schema.$defs!);
      const request = object(defs.request!);
      defs.request = {
        ...request,
        properties: { ...object(request.properties!), body: { $ref: "batch.schema.json" } },
      };
    });
    for (const [name, data] of jsonDir(CASES)) {
      expect(check(data), `${name}: ${JSON.stringify(check.errors)}`).toBe(true);
    }
  });

  it("receiver cases follow receiver/case.schema.json and expect valid CloudEvents", () => {
    const ceSchema = object(readJson(join(RECEIVER, "cloudevent.schema.json")));
    const checkCe = compileSchema(ceSchema as unknown as AnySchema);
    const checkCase = caseValidator(join(RECEIVER, "case.schema.json"), (schema) => {
      const expectProps = object(object(schema.properties!).expect!);
      const props = object(expectProps.properties!);
      props.events = { type: "array", items: ceSchema };
    });
    const cases = jsonDir(RECEIVER_CASES);
    expect(cases.length).toBeGreaterThan(0);
    for (const [name, data] of cases) {
      expect(checkCase(data), `${name}: ${JSON.stringify(checkCase.errors)}`).toBe(true);
      const events = object(object(data).expect!).events as unknown[];
      for (const [i, ev] of events.entries()) {
        expect(checkCe(ev), `${name} event[${i}]: ${JSON.stringify(checkCe.errors)}`).toBe(true);
      }
    }
  });

  it("receiver cases check the time of every event, and their own times agree", () => {
    for (const [name, data] of jsonDir(RECEIVER_CASES)) {
      const { events, timeChecks = [] } = object(object(data).expect!) as unknown as {
        events: { time: string; data: { receivedAt: string } }[];
        timeChecks?: { eventIndex: number; offsetMs?: number }[];
      };
      expect(
        timeChecks.map((check) => check.eventIndex),
        `${name}: one time check per event`,
      ).toEqual(events.map((_, index) => index));
      for (const [i, event] of events.entries()) {
        const offset = Date.parse(event.data.receivedAt) - Date.parse(event.time);
        expect(offset, `${name} event[${i}]`).toBe(timeChecks[i]!.offsetMs ?? 0);
      }
    }
  });

  it("the receiver test configuration and its registry agree", () => {
    const config = object(readJson(join(RECEIVER, "config.json")));
    const plan = readFileSync(join(RECEIVER, String(config.registryDir), "plan.yaml"), "utf8");
    expect(plan).toContain(`type_prefix: ${String(config.typePrefix)}\n`);
    expect(plan).toContain(`registry_base_url: ${String(config.schemaBaseUri)}\n`);
    expect(plan).toContain(`unplanned_mode: ${String(config.unplannedMode)}\n`);
  });

  it("ids are stable, unique and equal to file names; every rule named exists", () => {
    const known = documented();
    for (const dir of [MESSAGES, CASES, RECEIVER_CASES]) {
      const cases = jsonDir(dir);
      expect(cases.map(([, data]) => object(data).id)).toEqual(cases.map(([name]) => name));
      for (const [, data] of cases) {
        const id = String(object(data).id);
        for (const rule of object(data).rules as string[]) {
          expect(known.has(rule), `${id}: ${rule}`).toBe(true);
        }
      }
    }
  });

  it("every MUST rule has a case or a stated gap, and every gap is about a rule of the format", () => {
    const must = formatRules();
    expect(must.size).toBeGreaterThan(30);
    const withCase = new Set<string>();
    for (const dir of [MESSAGES, CASES, RECEIVER_CASES]) {
      for (const [, data] of jsonDir(dir))
        for (const rule of object(data).rules as string[]) withCase.add(rule);
    }
    const gaps = new Map(GAPS.map((gap) => [gap.rule, gap.reason]));
    const uncovered = [...must].filter((rule) => !withCase.has(rule) && !gaps.has(rule));
    const gapsAboutNoRule = [...gaps.keys()].filter((rule) => !must.has(rule));
    expect({ uncovered, gapsAboutNoRule }).toEqual({ uncovered: [], gapsAboutNoRule: [] });
    for (const gap of GAPS) expect(gap.reason.length, gap.rule).toBeGreaterThan(30);
  });

  it("every rule a gap covers is named in the documents", () => {
    const all = documented();
    expect(GAPS.filter((gap) => !all.has(gap.rule)).map((gap) => gap.rule)).toEqual([]);
  });
});

function documented(): Set<string> {
  const ids = new Set<string>();
  for (const { text } of specMarkdown())
    for (const m of text.matchAll(/`((?:CE|[MB])-[a-z0-9-]+)`/g)) ids.add(m[1]!);
  return ids;
}

describe("client cases", () => {
  const cases = jsonDir(CASES).map(([name, data]) => ({
    name,
    ...(object(data) as unknown as ClientCase),
  }));

  interface ClientCase {
    id: string;
    title: string;
    rules: string[];
    start: string;
    ids: string[];
    random?: number[];
    config: Record<string, never>;
    steps: Step[];
    expect: { requests: unknown[]; reports: unknown[]; browserUserIds?: Record<string, string> };
  }

  for (const c of cases) {
    it(`${c.id}: the reference client does what the case expects`, () => {
      const outcome = runClientCase(
        Date.parse(c.start),
        c.ids,
        c.random ?? [0.5],
        { anonymousId: ANONYMOUS, sessionId: SESSION, ...c.config },
        c.steps,
      );
      expect(outcome, c.title).toEqual({
        ok: true,
        requests: c.expect.requests,
        reports: c.expect.reports,
      });
    });

    it(`${c.id}: every request body is a valid batch, built from ids and config`, () => {
      const items = c.expect.requests.flatMap(
        (request) => (request as { body: { batch: unknown[] } }).body.batch,
      );
      const ids = new Set(c.ids);
      const used: string[] = [];
      for (const item of items) {
        const message = object(item as never);
        expect(validate("batch.schema.json", { batch: [item] } as never), c.id).toEqual([]);
        expect(ids.has(String(message.messageId)), `${c.id}: messageId from ids`).toBe(true);
        used.push(String(message.messageId));
      }
      for (const [messageId, userId] of Object.entries(c.expect.browserUserIds ?? {})) {
        const messages = items.map((item) => object(item as Json));
        const index = messages.findIndex((message) => message.messageId === messageId);
        expect(index, `${c.id}: browser expectation names a sent message`).toBeGreaterThan(0);
        expect(
          messages[index]!.userId,
          `${c.id}: the shared case leaves userId absent`,
        ).toBeUndefined();
        const identify = messages
          .slice(0, index)
          .reverse()
          .find((message) => message.type === "identify");
        expect(identify?.userId, `${c.id}: userId comes from the last identify`).toBe(userId);
      }
      // Ids are consumed in order: a retried request repeats its message, a later one never brings an earlier
      // id back, and a message dropped before it is sent (too_large, queue_full) leaves a hole.
      let current: string | undefined;
      let lastIndex = -1;
      for (const id of used) {
        if (id === current) continue;
        const index = c.ids.indexOf(id);
        expect(index, `${c.id}: id ${id} comes after the previous one`).toBeGreaterThan(lastIndex);
        current = id;
        lastIndex = index;
      }
      expect(c.expect.requests.length, `${c.id}: expects at least one request`).toBeGreaterThan(0);
    });

    it(`${c.id}: reports name ids of the case and follow the codes of the binding`, () => {
      const ids = new Set(c.ids);
      const codes = new Set([
        "delivered",
        "rejected",
        "failed",
        "retries_exhausted",
        "queue_full",
        "too_large",
        "invalid",
        "closed",
      ]);
      for (const report of c.expect.reports as { code: string; messageId: string }[]) {
        expect(ids.has(report.messageId), `${c.id}: ${report.messageId}`).toBe(true);
        expect(codes.has(report.code), `${c.id}: ${report.code}`).toBe(true);
      }
    });
  }

  it("a call step is a valid message once the library's fields are added, unless reported invalid", () => {
    for (const c of cases) {
      let n = 0;
      for (const step of c.steps) {
        const call = ["identify", "track", "page", "screen", "group", "alias"].find(
          (name) => name in step,
        );
        if (!call) continue;
        const fields = step[call as "track"] as Record<string, unknown>;
        const message = {
          type: call,
          messageId: c.ids[n++],
          timestamp: c.start,
          sentAt: c.start,
          anonymousId: ANONYMOUS,
          ...fields,
          context: { sessionId: SESSION, ...(fields.context as object) },
        };
        const errors = validate(`${call}.schema.json`, message as never);
        const invalid = (c.expect.reports as { code: string; messageId: string }[]).some(
          (r) => r.code === "invalid" && r.messageId === message.messageId,
        );
        if (invalid) expect(errors, `${c.id} step ${n}`).not.toEqual([]);
        else expect(errors, `${c.id} step ${n}`).toEqual([]);
      }
    }
  });
});

describe("the documents", () => {
  it("spec/README.md links every part of the format", () => {
    const readme = readFileSync(join(SPEC, "README.md"), "utf8");
    for (const part of [
      "model.md",
      "bindings/http-json.md",
      "schemas/ingest/",
      "mappings/cloudevents.md",
      "mappings/opentelemetry.md",
      "tck/",
    ]) {
      expect(readme, part).toContain(`](${part}`);
    }
    expect(readFileSync(join(INGEST, "README.md"), "utf8")).toContain("x-oae-rule");
  });

  it("the TCK README documents every step kind, config key and report code of the case schema", () => {
    const readme = readFileSync(join(TCK, "README.md"), "utf8");
    const schema = JSON.stringify(readJson(join(CLIENT, "case.schema.json")));
    for (const key of [
      "advanceMs",
      "respond",
      "flush",
      "close",
      "atMs",
      "messageId",
      "maxBatchSize",
      "maxRequestBytes",
      "closeTimeoutMs",
      "contentType",
    ]) {
      expect(schema, key).toContain(`"${key}"`);
      expect(readme, key).toContain(key);
    }
    for (const code of [
      "delivered",
      "rejected",
      "failed",
      "retries_exhausted",
      "queue_full",
      "too_large",
      "closed",
    ]) {
      expect(readme, code).toContain(`\`${code}\``);
    }
  });
});
