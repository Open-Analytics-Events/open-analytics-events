// Tests for scripts/release-secrets.mjs; run with `just test-scripts`. Side effects: none.
import assert from "node:assert/strict";
import { test } from "node:test";
import { REQUIRED, select } from "./release-secrets.mjs";

test("only the known names are pushed", () => {
  const secrets = new Map([...REQUIRED, "OTHER"].map((name) => [name, "made-up"]));
  assert.deepEqual(select(secrets), { push: REQUIRED, missing: [], ignored: ["OTHER"] });
});

test("absent and empty required secrets are missing", () => {
  const { push, missing } = select(
    new Map([
      ["MAVEN_CENTRAL_USERNAME", ""],
      ["NPM_TOKEN", "made-up"],
    ]),
  );
  assert.deepEqual(push, ["NPM_TOKEN"]);
  assert.deepEqual(missing, REQUIRED);
});
