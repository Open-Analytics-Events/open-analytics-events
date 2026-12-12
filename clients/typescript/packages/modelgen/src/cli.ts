// The generators of the model (ADR-007), run by `just generate` and `just generate-check`:
//   node --experimental-transform-types src/cli.ts generate   write the TypeScript and Java types and the schemas
//   node --experimental-transform-types src/cli.ts check      fail when any of them is stale or edited by hand
// The TypeScript needs the flag: the generated Protovalidate definitions use a TypeScript enum.
// TypeScript: Buf with protobuf-es (spec/buf.gen.yaml). Java: protoc's own generator, through the protoc of
// mise, fed with the descriptor set Buf compiles: no remote plugin, so `check` needs no network.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { fromBinary } from "@bufbuild/protobuf";
import { type FileDescriptorSet, FileDescriptorSetSchema } from "@bufbuild/protobuf/wkt";
import { generate, generateCore } from "./json-schema.ts";

export const REPO = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");
export const SPEC = join(REPO, "spec");
export const INGEST = join(SPEC, "schemas", "ingest");
export const CORE = join(REPO, "registry", "core");
/** Where the generated types live; what `check` compares them with. */
export const GENERATED = {
  ts: join(REPO, "clients/typescript/packages/proto/src/gen"),
  java: join(REPO, "clients/java/oae-proto/src/main/java"),
} as const;
/** The definitions the Java generator is given: every file of the model, and Protovalidate's, which the
 * generated classes of the model refer to. */
function protocFiles(): string[] {
  const files = compile().file.map((file) => file.name!);
  const own = files.filter((name) => name.startsWith("oae/"));
  const validate = files.filter((name) => name === "buf/validate/validate.proto");
  if (!own.length || !validate.length)
    throw new Error("the descriptor set has no model or no Protovalidate");
  return [...own, ...validate];
}

const BIN = createRequire(import.meta.url).resolve("@bufbuild/buf/bin/buf");

/** Runs Buf in spec/ with the local plugins on the path. */
function buf(args: string[]): Buffer {
  const bin = join(
    dirname(createRequire(import.meta.url).resolve("@bufbuild/protoc-gen-es/package.json")),
    "bin",
  );
  const run = spawnSync(process.execPath, [BIN, ...args], {
    cwd: SPEC,
    env: { ...process.env, PATH: `${bin}${process.env.PATH ? `:${process.env.PATH}` : ""}` },
    maxBuffer: 1 << 26,
  });
  if (run.status !== 0) throw new Error(`buf ${args.join(" ")} failed:\n${run.stderr.toString()}`);
  return run.stdout;
}

/** Compiles spec/ with Buf: the descriptor set with the comments. */
export function compile(): FileDescriptorSet {
  return fromBinary(FileDescriptorSetSchema, buf(["build", "-o", "-"]));
}

/** Runs protoc, the Java generator, on the descriptor set of spec/. */
function protoc(out: string): void {
  const set = join(REPO, "work/tmp/model/descriptor.binpb");
  mkdirSync(dirname(set), { recursive: true });
  writeFileSync(set, buf(["build", "-o", "-", "--as-file-descriptor-set"]));
  mkdirSync(out, { recursive: true });
  const run = spawnSync(
    "protoc",
    [`--java_out=${out}`, `--descriptor_set_in=${set}`, ...protocFiles()],
    {
      cwd: SPEC,
      maxBuffer: 1 << 26,
    },
  );
  if (run.status !== 0) throw new Error(`protoc failed:\n${run.stderr.toString()}`);
}

/** Every file under `root`, by path relative to it, with its content. */
function tree(root: string): Map<string, string> {
  const files = new Map<string, string>();
  if (!existsSync(root)) return files;
  for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    const path = join(root, name);
    if (/\.(ts|java|schema\.json)$/.test(name)) files.set(name, readFileSync(path, "utf8"));
  }
  return files;
}

export function runGenerators(scratch: string | undefined): void {
  // Left-overs of an earlier run would hide that something is no longer generated.
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  // In check mode the generators write under a scratch directory that stands in for spec/, so that the
  // relative `out` of the templates leads to a copy of the committed trees; `check` compares the two.
  buf(["generate", "--template", "buf.gen.yaml", ...(scratch ? ["-o", scratch] : [])]);
  protoc(scratch ? join(scratch, relative(SPEC, GENERATED.java)) : GENERATED.java);
  for (const [file, schema] of generate(compile())) {
    const path = join(scratch ?? SPEC, relative(SPEC, INGEST), file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(schema, null, 2)}\n`);
    if (!scratch) console.log(`spec/schemas/ingest/${file}`);
  }
  for (const [file, schema] of generateCore(compile())) {
    const path = join(scratch ?? SPEC, relative(SPEC, CORE), file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(schema, null, 2)}\n`);
    if (!scratch) console.log(`registry/core/${file}`);
  }
}

/** The differences between two trees, as lines to print. */
function differences(
  expected: Map<string, string>,
  actual: Map<string, string>,
  root: string,
): string[] {
  const lines: string[] = [];
  for (const [name, content] of expected)
    if (!actual.has(name)) lines.push(`missing: ${relative(REPO, join(root, name))}`);
    else if (actual.get(name) !== content)
      lines.push(`stale or edited: ${relative(REPO, join(root, name))}`);
  for (const name of actual.keys())
    if (!expected.has(name)) lines.push(`unknown: ${relative(REPO, join(root, name))}`);
  return lines;
}

function check(): number {
  const scratch = join(REPO, "work/tmp/model/check/spec");
  runGenerators(scratch);
  const problems: string[] = [];
  for (const committed of [GENERATED.ts, GENERATED.java, INGEST, CORE])
    problems.push(
      ...differences(tree(join(scratch, relative(SPEC, committed))), tree(committed), committed),
    );
  if (problems.length) console.error(`${problems.join("\n")}\nrun \`just generate\``);
  return problems.length ? 1 : 0;
}

function main(argv: string[]): number {
  const command = argv[0] ?? "generate";
  if (command === "generate") runGenerators(undefined);
  else if (command === "check") return check();
  else throw new Error(`unknown command ${command}: generate or check`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
