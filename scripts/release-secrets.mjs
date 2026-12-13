// Copies the release secrets from the Infisical `prod` environment to the GitHub environment
// `release`. Run with `just secrets-check` (names only) or `just secrets-push`.
// Never prints a value and writes none to disk. The server and project come from
// .infisical.yaml; log in with `infisical login`.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const ORGANISATION = "Open Analytics Events";
const ENVIRONMENT = "release";

export const REQUIRED = [
  "MAVEN_CENTRAL_USERNAME",
  "MAVEN_CENTRAL_PASSWORD",
  "MAVEN_GPG_PRIVATE_KEY",
];
// The passphrase is absent for a signing key without one. The npm token is needed only to publish
// a package for the first time; later releases use trusted publishing.
export const OPTIONAL = ["MAVEN_GPG_PASSPHRASE", "NPM_TOKEN"];

/** What would be pushed, what is missing, and what is in Infisical but never sent. */
export function select(secrets) {
  const known = [...REQUIRED, ...OPTIONAL];
  return {
    push: known.filter((name) => secrets.get(name)),
    missing: REQUIRED.filter((name) => !secrets.get(name)),
    ignored: [...secrets.keys()].filter((name) => !known.includes(name)).sort(),
  };
}

function read() {
  const run = spawnSync(
    "infisical",
    ["export", "--env=prod", "--format=json", "--expand=false", "--silent", "--org", ORGANISATION],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 },
  );
  // The CLI's own output is not repeated: it may hold values.
  if (run.status !== 0) throw new Error("could not read Infisical; check `infisical login`");
  return new Map(JSON.parse(run.stdout).map(({ key, value }) => [key, value]));
}

function main(command) {
  if (command !== "check" && command !== "push") {
    throw new Error("usage: release-secrets.mjs check|push");
  }
  const secrets = read();
  const { push, missing, ignored } = select(secrets);
  console.log(`present: ${push.join(", ") || "none"}`);
  console.log(`missing: ${missing.join(", ") || "none"}`);
  if (ignored.length) console.log(`not sent: ${ignored.join(", ")}`);
  if (command === "check") return missing.length ? 1 : 0;
  if (missing.length) throw new Error("nothing was pushed");
  for (const name of push) {
    const run = spawnSync("gh", ["secret", "set", name, "--env", ENVIRONMENT], {
      input: secrets.get(name),
      encoding: "utf8",
      stdio: ["pipe", "ignore", "inherit"],
    });
    if (run.status !== 0) throw new Error(`gh could not set ${name}`);
    console.log(`set ${name}`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = main(process.argv[2]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
