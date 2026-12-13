// Build, pack and smoke-test the published npm packages outside the workspace.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TS_ROOT = join(REPO, "clients", "typescript");
const PACKAGES = ["spec", "model", "core", "browser", "node", "testkit"];

const WORK = join(REPO, "work", "tmp", "npm-pack");
const TARBALLS = join(WORK, "tarballs");
const CONSUMER = join(WORK, "consumer");

function run(cmd, args, cwd) {
  execFileSync(cmd, args, { cwd, stdio: "inherit" });
}

rmSync(WORK, { recursive: true, force: true });
mkdirSync(TARBALLS, { recursive: true });
mkdirSync(CONSUMER, { recursive: true });

console.log("1. Building TypeScript packages...");
run("pnpm", ["build"], TS_ROOT);

console.log("2. Packing published npm packages...");
const packed = {};
for (const pkg of PACKAGES) {
  const pkgDir = join(TS_ROOT, "packages", pkg);
  run("pnpm", ["pack", "--pack-destination", TARBALLS], pkgDir);
  const files = readdirSync(TARBALLS).filter(
    (f) => f.startsWith(`openanalyticsevents-${pkg}-`) && f.endsWith(".tgz"),
  );
  if (files.length !== 1) {
    throw new Error(`Expected one tarball for ${pkg}, found: ${files.join(", ")}`);
  }
  packed[`@openanalyticsevents/${pkg}`] = join(TARBALLS, files[0]);
}

console.log("3. Checking tarball contents...");
for (const [name, tgz] of Object.entries(packed)) {
  const list = execFileSync("tar", ["-tzf", tgz], { encoding: "utf8" }).split("\n").filter(Boolean);
  // Only what a user needs: no sources, tests or local files.
  for (const entry of list) {
    const allowed =
      /^package\/(package\.json|README\.md|LICENSE|dist\/.+)$/.test(entry) &&
      !/(\/test\/|\/src\/|\.test\.|conformance|\/\.)/.test(entry);
    if (!allowed) throw new Error(`Tarball ${name} contains disallowed file: ${entry}`);
  }
  for (const needed of ["package/package.json", "package/LICENSE"]) {
    if (!list.includes(needed)) throw new Error(`Tarball ${name} lacks ${needed}`);
  }
  console.log(`   OK ${name} (${list.length} files)`);
}

console.log("4. Installing tarballs into empty consumer project...");
const consumerPkg = {
  name: "oae-npm-pack-consumer",
  private: true,
  type: "module",
  dependencies: packed,
};
writeFileSync(join(CONSUMER, "package.json"), JSON.stringify(consumerPkg, null, 2) + "\n");
// The overrides send the packages' dependencies on each other to the tarballs too. A workspace
// file of its own also keeps pnpm from looking for one further up.
const overrides = Object.entries(packed).map(([name, path]) => `  "${name}": "file:${path}"`);
writeFileSync(join(CONSUMER, "pnpm-workspace.yaml"), `overrides:\n${overrides.join("\n")}\n`);
run("pnpm", ["install", "--no-lockfile"], CONSUMER);

const verifyScript = `import assert from "node:assert/strict";
import { OaeClient as NodeClient } from "@openanalyticsevents/node";
import { OaeClient as BrowserClient } from "@openanalyticsevents/browser";
import {
  loadMessageCases,
  loadReceiverCases,
  loadReceiverConfig,
  runReceiverMessageCases,
  startTestEndpoint,
} from "@openanalyticsevents/testkit";

const received = [];
const endpoint = await startTestEndpoint({
  writeKey: "wk_pack_test",
  onAccept: (msg) => received.push(msg),
});

try {
  // Node client -> testkit
  const nodeClient = new NodeClient({ url: endpoint.url, writeKey: "wk_pack_test" });
  nodeClient.track({ userId: "u-node", event: "Pack Node Event" });
  await nodeClient.close();

  // Browser client -> testkit. Without autoContext it needs no page to run.
  const browserClient = new BrowserClient({
    url: endpoint.url,
    writeKey: "wk_pack_test",
    consent: true,
    autoContext: false,
  });
  browserClient.track({ event: "Pack Browser Event" });
  await browserClient.close();

  assert.equal(received.length, 2, "expected 2 accepted events");
  assert.equal(received[0].event, "Pack Node Event");
  assert.equal(received[1].event, "Pack Browser Event");

  assert.ok(loadReceiverCases().length > 0, "expected bundled receiver TCK cases");
  assert.ok(loadReceiverConfig(), "expected the bundled receiver TCK config");

  // Testkit message TCK cases using bundled spec/
  const cases = loadMessageCases();
  assert.ok(cases.length > 0, "expected bundled message TCK cases");
  const report = await runReceiverMessageCases({
    receiverUrl: endpoint.url,
    config: { ...loadReceiverConfig(), writeKey: "wk_pack_test" },
  });
  assert.deepEqual(report.results.filter((result) => !result.passed), []);
  console.log(\`Consumer verified: 2 client events + \${report.results.length} message TCK cases.\`);
} finally {
  await endpoint.close();
}
`;

writeFileSync(join(CONSUMER, "verify.mjs"), verifyScript);
console.log("5. Running consumer verification...");
run("node", ["verify.mjs"], CONSUMER);
