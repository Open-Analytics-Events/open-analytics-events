# OAE task runner. `just --list` shows every recipe. Temporary files go to work/ (never committed).
# Node and pnpm come from mise (run `just` through mise: a shell with `mise activate`, or `mise x -- just ...`).

default:
    @just --list

# Show the toolchain versions in use.
tools:
    @node --version
    @pnpm --version
    @java -version 2>&1 | head -n 1
    @just --version

# --- Planning -------------------------------------------------------------------------------------

# Regenerate the plans index from each plan's front matter and steps.
plans-index:
    node scripts/plans-index.mjs

# Fail when the plans index is stale or a plan breaks the status rules.
plans-check:
    node scripts/plans-index.mjs --check

# List the open plans in order.
plans-open:
    node scripts/plans-index.mjs --open

# --- Checks ---------------------------------------------------------------------------------------

# Tests of the repository scripts themselves.
test-scripts:
    node --test "scripts/*.test.mjs"

# Which release secrets Infisical holds, by name; prints no values.
secrets-check:
    @node scripts/release-secrets.mjs check

# Copy the release secrets from Infisical to the GitHub `release` environment.
secrets-push:
    @node scripts/release-secrets.mjs push

# Every relative link in the Markdown files resolves.
links-check:
    node scripts/links-check.mjs

# Install the TypeScript workspace's dependencies and the browser of the page tests.
install-ts:
    cd clients/typescript && pnpm install --frozen-lockfile
    cd clients/typescript && pnpm --filter @openanalyticsevents/browser exec playwright install chromium

# TypeScript workspace: ESLint, tsc, Vitest.
ts:
    cd clients/typescript && pnpm lint && pnpm typecheck && pnpm test
    clients/typescript/node_modules/.bin/eslint -c clients/typescript/eslint.config.js examples server

# Java modules: compile, JUnit, Spotless check (JDK from SDKMAN, Maven through the wrapper). `clean`
# because the compiler plugin can miss a file restored with the same size and mtime second.
java:
    cd clients/java && ./mvnw -B clean verify

# The Java tests once more on a 17 runtime, the oldest the libraries support. Needs a
# 17 JDK from SDKMAN (`sdk install java <17.x>-amzn`, without making it the default) or JAVA17_HOME.
java-17:
    cd clients/java && home="${JAVA17_HOME:-$(ls -d "$HOME"/.sdkman/candidates/java/17.* 2>/dev/null | tail -n 1)}" && { test -x "$home/bin/java" || { echo "java-17: no JDK 17 found" >&2; exit 1; }; } && ./mvnw -B clean test "-Djvm=$home/bin/java"

# Embeddable Java receiver and sink contract (uses the locally installed oae-model).
server-java:
    cd clients/java && ./mvnw -B -q install -DskipTests -Dspotless.check.skip=true
    cd server/java && ./mvnw -B clean verify

# Format everything: Prettier (TypeScript workspace and scripts), Spotless (Java).
fmt: fmt-ts fmt-java fmt-server-java

fmt-ts:
    cd clients/typescript && pnpm format && pnpm exec prettier --config .prettierrc.json --ignore-path ../../.gitignore --write ../../scripts ../../examples ../../server

fmt-java:
    cd clients/java && ./mvnw -B -q spotless:apply

# Fail when something is not formatted.
fmt-check: fmt-ts-check fmt-java-check fmt-server-java-check

fmt-ts-check:
    cd clients/typescript && pnpm format:check && pnpm exec prettier --config .prettierrc.json --ignore-path ../../.gitignore --check ../../scripts ../../examples ../../server

fmt-java-check:
    cd clients/java && ./mvnw -B spotless:check

fmt-server-java:
    cd server/java && ./mvnw -B -q spotless:apply

fmt-server-java-check:
    cd server/java && ./mvnw -B spotless:check

# Run versioned client cases and live HTTP delivery through the testkit.
tck:
    cd clients/typescript && pnpm exec vitest run packages/testkit/test/tck.test.ts --reporter=verbose
    cd clients/typescript && node packages/testkit/tck/live.ts

# Send a first event from browser, node, or java to the local testkit.
example client:
    node examples/run.ts {{quote(client)}}

# Run all three quickstarts.
examples: (example "browser") (example "node") (example "java")

# --- The model (ADR-007) --------------------------------------------------------------------------

# The generators of the model, from spec/proto. Node needs the flag: the generated Protovalidate
# definitions use a TypeScript enum. `check` runs the generators into work/tmp and compares.
modelgen cmd:
    cd clients/typescript/packages/modelgen && node --experimental-transform-types --no-warnings src/cli.ts {{cmd}}

# Write the generated ingest schemas and the TypeScript and Java types. Committed, never edited by hand.
generate:
    @just modelgen generate

# Fail when generated output is stale or was edited by hand.
generate-check:
    @just modelgen check

# Lint the example schema registry.
registry-lint:
    node server/registry/src/cli.ts registry lint ./registry

# --- Packaging ------------------------------------------------------------------------------------

# Build, pack and smoke-test the published npm packages outside the workspace.
pack-npm:
    node scripts/pack-npm.mjs

# Build, install into an empty local repo, and smoke-test the published Java artifacts.
pack-java:
    node scripts/pack-java.mjs

# Local dry run of the release (packs npm + Java into work/ without signing or uploading).
release-dry-run: release-version pack-npm pack-java

# Release: check, tag and push; CI then publishes. Run `secrets-push` once before the first one.
release version:
    #!/usr/bin/env bash
    set -euo pipefail
    version={{quote(version)}}
    tag="v$version"
    stop() { echo "release: $1" >&2; exit 1; }
    node scripts/release-version.mjs "$version"
    [ "$(git branch --show-current)" = main ] || stop "not on main"
    [ -z "$(git status --porcelain)" ] || stop "uncommitted changes"
    [ -z "$(git tag --list "$tag")" ] || stop "tag $tag already exists"
    remote="$(git ls-remote --tags origin "refs/tags/$tag")"
    [ -z "$remote" ] || stop "tag $tag is already on origin"
    head="$(git rev-parse HEAD)"
    just verify
    just release-dry-run
    [ "$(git rev-parse HEAD)" = "$head" ] && [ -z "$(git status --porcelain)" ] || stop "the tree changed during the checks"
    echo
    echo "Pushing main and $tag to origin publishes $version to npm and Maven Central. This cannot be undone."
    read -r -p "Type $tag to continue: " answer
    [ "$answer" = "$tag" ] || stop "cancelled"
    git tag -m "$tag" "$tag"
    git push --atomic origin main "refs/tags/$tag" || { git tag -d "$tag"; stop "push failed"; }

# Every published artifact carries one version.
release-version:
    node scripts/release-version.mjs

# --- The gate --------------------------------------------------------------------------------------

# Everything: scripts, plans, links, formatting, TypeScript and Java.
verify: test-scripts release-version plans-check links-check fmt-check generate-check registry-lint ts java java-17 server-java tck examples
