import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parsePlan } from "../src/plan.ts";
import {
  lintRegistry,
  loadRegistry,
  lockRegistry,
  readLock,
  requiredBump,
  runCli,
} from "../src/index.ts";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const EXAMPLE_REGISTRY = join(REPO, "registry");
const TMP_BASE = join(REPO, "work/tmp/registry-tests");

const createdDirs: string[] = [];

function copyExampleRegistry(): string {
  const dir = mkdtempSync(`${TMP_BASE}-`);
  cpSync(EXAMPLE_REGISTRY, dir, { recursive: true });
  createdDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("C13: registry lint rules (passing and failing fixtures)", () => {
  it("passes on the example registry", () => {
    const res = lintRegistry(EXAMPLE_REGISTRY);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.warnings).toEqual([]);
  });

  it("Rule 1: rejects unknown non-x-oae- keyword in strict mode", () => {
    const dir = copyExampleRegistry();
    const p = join(dir, "events/track/order_completed/1.0.0.schema.json");
    const schema = JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
    schema["x-custom-bad"] = true;
    writeFileSync(p, JSON.stringify(schema, null, 2));
    rmSync(join(dir, "registry.lock"));
    lockRegistry(dir);

    const res = lintRegistry(dir);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.rule === 1)).toBe(true);
  });

  it("Rule 2: rejects $id mismatch", () => {
    const dir = copyExampleRegistry();
    const p = join(dir, "events/track/order_completed/1.0.0.schema.json");
    const schema = JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
    schema.$id = "https://schemas.openanalyticsevents.io/oae/events/track/wrong/1.0.0.json";
    writeFileSync(p, JSON.stringify(schema, null, 2));
    rmSync(join(dir, "registry.lock"));
    lockRegistry(dir);

    const res = lintRegistry(dir);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.rule === 2)).toBe(true);
  });

  it("Rule 3: rejects planned event schema missing core allOf", () => {
    const dir = copyExampleRegistry();
    const p = join(dir, "events/track/order_completed/1.0.0.schema.json");
    const schema = JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
    delete schema.allOf;
    writeFileSync(p, JSON.stringify(schema, null, 2));
    rmSync(join(dir, "registry.lock"));
    lockRegistry(dir);

    const res = lintRegistry(dir);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.rule === 3)).toBe(true);
  });

  it("Rule 4: rejects a changed locked file and lockRegistry never rewrites existing entries", () => {
    const dir = copyExampleRegistry();
    const p = join(dir, "events/track/order_completed/1.0.0.schema.json");
    const uri =
      "https://schemas.openanalyticsevents.io/oae/events/track/order_completed/1.0.0.json";
    const beforeHash = readLock(dir)[uri];

    writeFileSync(p, `${readFileSync(p, "utf8")}\n`);
    // lockRegistry must not overwrite the existing hash
    lockRegistry(dir);
    expect(readLock(dir)[uri]).toBe(beforeHash);

    const res = lintRegistry(dir);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.rule === 4)).toBe(true);
  });

  it("Rule 5: rejects a bump that is too small (minor bump for breaking change)", () => {
    const dir = copyExampleRegistry();
    // Add 1.1.0 that adds a required property (warrants major, not minor)
    const v1 = JSON.parse(
      readFileSync(join(dir, "events/track/order_completed/1.0.0.schema.json"), "utf8"),
    ) as Record<string, unknown>;
    const v11 = structuredClone(v1);
    v11.$id = "https://schemas.openanalyticsevents.io/oae/events/track/order_completed/1.1.0.json";
    const inner = (v11.properties as Record<string, Record<string, unknown>>).properties!;
    (inner.required as string[]).push("coupon");
    (inner.properties as Record<string, unknown>).coupon = { type: "string", "x-oae-pii": "none" };
    writeFileSync(
      join(dir, "events/track/order_completed/1.1.0.schema.json"),
      JSON.stringify(v11, null, 2),
    );

    const planPath = join(dir, "plan.yaml");
    const planText = readFileSync(planPath, "utf8").replace(
      "- { version: 2.0.0, status: active }",
      "- { version: 1.1.0, status: deprecated, sunset: 2027-03-01 }\n      - { version: 2.0.0, status: active }",
    );
    writeFileSync(planPath, planText);
    lockRegistry(dir);

    const res = lintRegistry(dir);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.rule === 5)).toBe(true);
  });

  it("Rule 5: accepts valid patch (annotation only) and minor (optional property) bumps", () => {
    const base = {
      type: "object",
      required: ["a"],
      properties: {
        a: { type: "string", enum: ["x"] },
        n: { type: "number", minimum: 10, maximum: 100 },
      },
    };
    expect(requiredBump(base, { ...base, description: "updated docs" })).toBe("patch");
    expect(
      requiredBump(base, {
        ...base,
        properties: {
          ...base.properties,
          opt: { type: "boolean" },
        },
      }),
    ).toBe("minor");
    expect(
      requiredBump(base, {
        ...base,
        properties: {
          ...base.properties,
          n: { type: "number", minimum: 0, maximum: 200 },
        },
      }),
    ).toBe("minor");
    expect(
      requiredBump(base, {
        ...base,
        properties: {
          ...base.properties,
          a: { type: "string", enum: ["x", "y"] },
        },
      }),
    ).toBe("minor");
    expect(
      requiredBump(base, {
        ...base,
        properties: {
          ...base.properties,
          n: { type: "number", minimum: 20, maximum: 100 },
        },
      }),
    ).toBe("major");
  });

  it("Rule 6: warns when x-oae-pii is missing (P0 warning) and errors when invalid", () => {
    const dir = copyExampleRegistry();
    const p = join(dir, "events/track/order_completed/1.0.0.schema.json");
    const schema = JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
    const inner = (schema.properties as Record<string, Record<string, unknown>>).properties!;
    delete (inner.properties as Record<string, Record<string, unknown>>).order_id!["x-oae-pii"];
    writeFileSync(p, JSON.stringify(schema, null, 2));
    rmSync(join(dir, "registry.lock"));
    lockRegistry(dir);

    const res = lintRegistry(dir);
    expect(res.ok).toBe(true);
    expect(res.warnings.some((w) => w.rule === 6)).toBe(true);
  });

  it("Rule 6: direct properties must remain valid after hashing or dropping", () => {
    const invalidDefinitions: Record<string, unknown>[] = [
      { type: "number", "x-oae-pii": "direct" },
      { type: "string", format: "email", "x-oae-pii": "direct" },
      { type: "string", pattern: "^x", "x-oae-pii": "direct" },
      { type: "string", enum: ["x"], "x-oae-pii": "direct" },
    ];
    for (const definition of invalidDefinitions) {
      const dir = copyExampleRegistry();
      const p = join(dir, "events/track/order_completed/1.0.0.schema.json");
      const schema = JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
      const inner = (schema.properties as Record<string, Record<string, unknown>>).properties!;
      (inner.properties as Record<string, unknown>).contact = definition;
      writeFileSync(p, JSON.stringify(schema, null, 2));
      rmSync(join(dir, "registry.lock"));
      lockRegistry(dir);
      const res = lintRegistry(dir);
      expect(res.errors.some((e) => e.rule === 6 && e.message.includes("contact"))).toBe(true);
    }

    const dir = copyExampleRegistry();
    const p = join(dir, "events/track/order_completed/1.0.0.schema.json");
    const schema = JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
    const inner = (schema.properties as Record<string, Record<string, unknown>>).properties!;
    (inner.properties as Record<string, unknown>).order_id = {
      type: "string",
      "x-oae-pii": "direct",
    };
    writeFileSync(p, JSON.stringify(schema, null, 2));
    rmSync(join(dir, "registry.lock"));
    lockRegistry(dir);
    expect(lintRegistry(dir).errors.some((e) => e.rule === 6)).toBe(true);
  });

  it("Rule 7: rejects slug collisions between two registry names", () => {
    const dir = copyExampleRegistry();
    const planPath = join(dir, "plan.yaml");
    const extra = `\n  - name: order-completed\n    call: track\n    owner: team-other\n    versions:\n      - { version: 1.0.0, status: active }\n`;
    writeFileSync(planPath, `${readFileSync(planPath, "utf8")}${extra}`);

    const res = lintRegistry(dir);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.rule === 7)).toBe(true);
  });
});

describe("loadRegistry", () => {
  it("validates core calls and selects active major first, then deprecated before sunset", () => {
    const reg = loadRegistry(EXAMPLE_REGISTRY);

    const coreOk = reg.validateCore("identify", {
      userId: "u1",
      receivedAt: "2026-04-01T12:00:00.000Z",
    });
    expect(coreOk.valid).toBe(true);
    expect(coreOk.dataschema).toBe(
      "https://schemas.openanalyticsevents.io/oae/core/identify/1.0.0.json",
    );

    // Matches v2 (active)
    const v2 = reg.validateTrack(
      "order_completed",
      {
        userId: "u1",
        event: "Order Completed",
        properties: { order_id: "o1", revenue: 10, currency: "USD", item_count: 2 },
        receivedAt: "2026-04-01T12:00:00.000Z",
      },
      new Date("2026-06-01T00:00:00Z"),
    );
    expect(v2).toMatchObject({
      matched: true,
      valid: true,
      major: 2,
      version: "2.0.0",
      deprecated: false,
    });

    // Falls back to v1 (deprecated) before sunset 2027-03-01
    const v1BeforeSunset = reg.validateTrack(
      "order_completed",
      {
        userId: "u1",
        event: "Order Completed",
        properties: { order_id: "o1", revenue: 10, currency: "USD" },
        receivedAt: "2026-04-01T12:00:00.000Z",
      },
      new Date("2026-06-01T00:00:00Z"),
    );
    expect(v1BeforeSunset).toMatchObject({
      matched: true,
      valid: true,
      major: 1,
      version: "1.0.0",
      deprecated: true,
    });

    // After sunset 2027-03-01, v1 is treated as retired so v1 payload fails against v2
    const v1AfterSunset = reg.validateTrack(
      "order_completed",
      {
        userId: "u1",
        event: "Order Completed",
        properties: { order_id: "o1", revenue: 10, currency: "USD" },
        receivedAt: "2027-04-01T12:00:00.000Z",
      },
      new Date("2027-04-01T00:00:00Z"),
    );
    expect(v1AfterSunset).toMatchObject({ matched: true, valid: false });

    // Unplanned event
    expect(
      reg.validateTrack("something_else", {
        userId: "u1",
        event: "Something Else",
        receivedAt: "2026-04-01T12:00:00.000Z",
      }),
    ).toEqual({ matched: false });
  });
});

describe("oae registry CLI", () => {
  it("runs lint, lock, and slug commands", () => {
    const out: string[] = [];
    const err: string[] = [];
    const io = { stdout: (l: string) => out.push(l), stderr: (l: string) => err.push(l) };

    expect(runCli(["registry", "lint", EXAMPLE_REGISTRY], io)).toBe(0);
    expect(out.at(-1)).toContain("lint ok");

    expect(runCli(["registry", "slug", "Order Completed"], io)).toBe(0);
    expect(out).toContain("slug: order_completed");
    expect(out).toContain("type: io.openanalyticsevents.track.order_completed.v1");

    const dir = copyExampleRegistry();
    expect(runCli(["registry", "lock", dir], io)).toBe(0);
    expect(out.at(-1)).toContain("up to date");
  });

  it("slug reports an unreadable --dir and exits with 1", () => {
    const err: string[] = [];
    const out: string[] = [];
    const io = { stdout: (l: string) => out.push(l), stderr: (l: string) => err.push(l) };
    const missing = join(copyExampleRegistry(), "missing");

    expect(runCli(["registry", "slug", "Order Completed", "--dir", missing], io)).toBe(1);
    expect(err.at(-1)).toMatch(/^slug failed: .*plan\.yaml/);
  });

  it("runs when started through a symlink", () => {
    const link = join(copyExampleRegistry(), "oae.ts");
    symlinkSync(join(REPO, "server/registry/src/cli.ts"), link);

    const out = execFileSync(process.execPath, [link, "registry", "lint", EXAMPLE_REGISTRY], {
      encoding: "utf8",
    });
    expect(out).toContain("lint ok");
  });

  it("can be imported when argv[1] is not a file", () => {
    const index = new URL("../src/index.ts", import.meta.url).href;
    const script = `process.argv[1] = "no-such-file"; await import(${JSON.stringify(index)});`;

    expect(() =>
      execFileSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" }),
    ).not.toThrow();
  });
});

describe("review fixes", () => {
  it("rule 5: any x-oae-pii change requires MAJOR, other annotations stay PATCH", () => {
    const base = {
      type: "object",
      properties: { a: { type: "string", "x-oae-pii": "none" } },
    };
    const withPii = (v?: string) => ({
      ...base,
      properties: { a: { type: "string", ...(v ? { "x-oae-pii": v } : {}) } },
    });
    expect(requiredBump(base, withPii("direct"))).toBe("major");
    expect(requiredBump(base, withPii("pseudonymous"))).toBe("major");
    expect(requiredBump(base, withPii())).toBe("major");
    expect(requiredBump(withPii(), withPii("none"))).toBe("major");
    expect(requiredBump(base, withPii("none"))).toBe("patch");
    expect(
      requiredBump(base, {
        ...base,
        properties: { a: { type: "string", "x-oae-pii": "none", description: "d" } },
      }),
    ).toBe("patch");
  });

  const head = "profile: oae/1\ntype_prefix: a.b\nregistry_base_url: https://x.test/oae\nevents:\n";

  it("plan: rejects impossible sunset dates and duplicate versions", () => {
    const ev = (versions: string) =>
      `${head}  - name: E\n    call: track\n    owner: o\n    versions:\n${versions}`;
    expect(() =>
      parsePlan(ev("      - { version: 1.0.0, status: deprecated, sunset: 2027-13-45 }\n")),
    ).toThrow(/YYYY-MM-DD/);
    expect(() =>
      parsePlan(ev("      - { version: 1.0.0, status: deprecated, sunset: 2027-02-30 }\n")),
    ).toThrow(/YYYY-MM-DD/);
    expect(() =>
      parsePlan(
        ev(
          "      - { version: 1.0.0, status: active }\n      - { version: 1.0.0, status: active }\n",
        ),
      ),
    ).toThrow(/twice/);
    expect(() =>
      parsePlan(ev("      - { version: 1.0.0, status: deprecated, sunset: 2028-02-29 }\n")),
    ).not.toThrow();
  });

  it("lint: fails on a published schema missing from registry.lock", () => {
    const dir = copyExampleRegistry();
    rmSync(join(dir, "registry.lock"));
    const res = lintRegistry(dir);
    expect(res.ok).toBe(false);
    expect(res.errors.filter((e) => e.rule === 4)).toHaveLength(8);
    lockRegistry(dir);
    expect(lintRegistry(dir).ok).toBe(true);
  });

  it("loader: validateTrack never resolves a planned event of another call", () => {
    const dir = copyExampleRegistry();
    const plan = join(dir, "plan.yaml");
    writeFileSync(
      plan,
      `${readFileSync(plan, "utf8")}  - name: Home\n    call: page\n    owner: t\n    versions:\n      - { version: 1.0.0, status: active }\n`,
    );
    const src = join(dir, "events/track/order_completed/1.0.0.schema.json");
    const schema = JSON.parse(readFileSync(src, "utf8")) as Record<string, unknown>;
    schema.$id = "https://schemas.openanalyticsevents.io/oae/events/page/home/1.0.0.json";
    schema.allOf = [{ $ref: "https://schemas.openanalyticsevents.io/oae/core/page/1.0.0.json" }];
    delete schema.properties;
    mkdirSync(join(dir, "events/page/home"), { recursive: true });
    writeFileSync(join(dir, "events/page/home/1.0.0.schema.json"), JSON.stringify(schema));
    lockRegistry(dir);
    const reg = loadRegistry(dir);
    expect(reg.validateTrack("home", {})).toEqual({ matched: false });
  });

  it("lint: rejects a direct annotation anywhere the collector would not act on it", () => {
    const dir = copyExampleRegistry();
    const path = join(dir, "events/track/order_completed/2.0.0.schema.json");
    const schema = JSON.parse(readFileSync(path, "utf8"));
    schema.properties.properties.properties.buyer = {
      type: "object",
      properties: { email: { type: "string", "x-oae-pii": "direct" } },
      "x-oae-pii": "none",
    };
    writeFileSync(path, JSON.stringify(schema));
    const res = lintRegistry(dir);
    expect(res.errors.filter((e) => e.rule === 6).map((e) => e.message)).toEqual([
      expect.stringContaining("/properties/properties/properties/buyer/properties/email"),
    ]);
  });
});

describe("oae registry diff", () => {
  const baseSchema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "Order Completed",
    type: "object",
    properties: {
      properties: {
        type: "object",
        required: ["order_id"],
        properties: {
          order_id: { type: "string", "x-oae-pii": "none" },
          total: { type: "number", minimum: 0, "x-oae-pii": "none" },
        },
        additionalProperties: false,
      },
    },
  };

  function runDiff(a: unknown, b: unknown): { code: number; stdout: string[]; stderr: string[] } {
    const dir = copyExampleRegistry();
    const fileA = join(dir, "a.schema.json");
    const fileB = join(dir, "b.schema.json");
    writeFileSync(fileA, JSON.stringify(a, null, 2));
    writeFileSync(fileB, JSON.stringify(b, null, 2));
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = runCli(["registry", "diff", fileA, fileB], {
      stdout: (l) => stdout.push(l),
      stderr: (l) => stderr.push(l),
    });
    return { code, stdout, stderr };
  }

  it("prints none for identical schemas", () => {
    const res = runDiff(baseSchema, structuredClone(baseSchema));
    expect(res.code).toBe(0);
    expect(res.stdout).toEqual(["none"]);
  });

  it("prints patch for annotation-only changes", () => {
    const next = structuredClone(baseSchema);
    next.title = "Order Completed (updated title)";
    const res = runDiff(baseSchema, next);
    expect(res.code).toBe(0);
    expect(res.stdout).toEqual(["patch"]);
  });

  it("prints minor when adding an optional property", () => {
    const next = structuredClone(baseSchema);
    (next.properties.properties.properties as Record<string, unknown>).coupon = {
      type: "string",
      "x-oae-pii": "none",
    };
    const res = runDiff(baseSchema, next);
    expect(res.code).toBe(0);
    expect(res.stdout).toEqual(["minor"]);
  });

  it("prints major when adding a required property", () => {
    const next = structuredClone(baseSchema);
    next.properties.properties.required.push("total");
    const res = runDiff(baseSchema, next);
    expect(res.code).toBe(0);
    expect(res.stdout).toEqual(["major"]);
  });
});

describe("registry.lock enforcement at load", () => {
  it("fails load when a published schema is changed after locking", () => {
    const dir = copyExampleRegistry();
    const path = join(dir, "events/track/order_completed/2.0.0.schema.json");
    const schema = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    schema.description = "tampered";
    writeFileSync(path, JSON.stringify(schema, null, 2));
    expect(() => loadRegistry(dir)).toThrow(/registry\.lock/);
  });

  it("fails load when a published schema has no registry.lock entry", () => {
    const dir = copyExampleRegistry();
    const lockPath = join(dir, "registry.lock");
    const lock = JSON.parse(readFileSync(lockPath, "utf8")) as Record<string, string>;
    delete lock[
      "https://schemas.openanalyticsevents.io/oae/events/track/order_completed/2.0.0.json"
    ];
    writeFileSync(lockPath, JSON.stringify(lock, null, 2));
    expect(() => loadRegistry(dir)).toThrow(/not in registry\.lock/);
  });

  it("fails load when a locked version that no longer validates anything is changed", () => {
    const dir = copyExampleRegistry();
    const path = join(dir, "events/track/order_completed/1.0.0.schema.json");
    writeFileSync(path, `${readFileSync(path, "utf8")}\n`);
    const planPath = join(dir, "plan.yaml");
    const plan = readFileSync(planPath, "utf8");
    const retired = plan.replace(/(version: 1\.0\.0, status: )\w+/, "$1retired");
    expect(retired).not.toBe(plan);
    writeFileSync(planPath, retired);
    expect(() => loadRegistry(dir)).toThrow(/Locked file changed.*1\.0\.0/);
  });

  it("fails load when a core schema is changed or the lock file is gone", () => {
    const dir = copyExampleRegistry();
    const path = join(dir, "core/track/1.0.0.schema.json");
    writeFileSync(path, `${readFileSync(path, "utf8")}\n`);
    expect(() => loadRegistry(dir)).toThrow(/Locked file changed: core\/track/);
    rmSync(join(dir, "registry.lock"));
    expect(() => loadRegistry(dir)).toThrow(/not in registry\.lock/);
  });

  it("loads a draft schema without a registry.lock entry when allowDraft is true", () => {
    const dir = copyExampleRegistry();
    const planPath = join(dir, "plan.yaml");
    writeFileSync(
      planPath,
      `${readFileSync(planPath, "utf8")}  - name: Draft Event\n    call: track\n    owner: team-web\n    versions:\n      - { version: 1.0.0, status: draft }\n`,
    );
    mkdirSync(join(dir, "events/track/draft_event"), { recursive: true });
    writeFileSync(
      join(dir, "events/track/draft_event/1.0.0.schema.json"),
      JSON.stringify({
        $schema: "https://json-schema.org/draft/2020-12/schema",
        $id: "https://schemas.openanalyticsevents.io/oae/events/track/draft_event/1.0.0.json",
        type: "object",
        allOf: [{ $ref: "https://schemas.openanalyticsevents.io/oae/core/track/1.0.0.json" }],
        properties: {
          properties: {
            type: "object",
            properties: { label: { type: "string", "x-oae-pii": "none" } },
            additionalProperties: false,
          },
        },
      }),
    );

    const reg = loadRegistry(dir, { allowDraft: true });
    const res = reg.validateTrack("draft_event", {
      userId: "u_1",
      event: "Draft Event",
      receivedAt: "2026-12-12T00:00:00.000Z",
      properties: { label: "ok" },
    });
    expect(res.matched && res.valid).toBe(true);
  });
});
