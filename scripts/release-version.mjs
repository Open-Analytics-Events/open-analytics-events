// Every published artifact, and the library version the clients send, carry one version.
// With an argument (a tag such as v1.2.3), that version must be the tag's.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(REPO, path), "utf8");

const found = [];
function take(path, pattern) {
  const match = read(path).match(pattern);
  if (!match) throw new Error(`No version in ${path}`);
  found.push([path, match[1]]);
}

for (const name of ["spec", "model", "core", "browser", "node", "testkit"]) {
  take(`clients/typescript/packages/${name}/package.json`, /"version": "([^"]+)"/);
}
for (const path of ["server/core/package.json", "server/registry/package.json"]) {
  take(path, /"version": "([^"]+)"/);
}
for (const name of ["browser", "node"]) {
  take(`clients/typescript/packages/${name}/src/index.ts`, /const LIBRARY = .*version: "([^"]+)"/);
}
take(
  "clients/java/oae-client/src/main/java/io/openanalyticsevents/client/OaeClient.java",
  /"oae-client", "version", "([^"]+)"/,
);
for (const [path, parent] of [
  ["clients/java/pom.xml", "oae-client-parent"],
  ["server/java/pom.xml", "oae-server-parent"],
]) {
  take(path, new RegExp(`<artifactId>${parent}</artifactId>\\s*<version>([^<]+)</version>`));
}

const expected = process.argv[2]?.replace(/^v/, "") ?? found[0][1];
const wrong = found.filter(([, version]) => version !== expected);
if (wrong.length > 0) {
  for (const [path, version] of wrong) console.error(`${path}: ${version}, expected ${expected}`);
  process.exit(1);
}
console.log(`Release version ${expected} (${found.length} places)`);
