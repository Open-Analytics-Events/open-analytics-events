// Tests for scripts/links-check.mjs; run with `just test-scripts`. Side effects: none.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { brokenLinks, check, linkTargets, markdownFiles } from "./links-check.mjs";

test("relative link targets are extracted and stripped of anchors", () => {
  const text =
    '[a](b.md#x) ![i](img.png) [e](<c d.md>) [u](https://x.y/z) [m](mailto:a@b.c) [r](/abs) [h](#only) [t](target "title")';
  assert.deepEqual(linkTargets(text), ["b.md", "img.png", "c d.md", "target"]);
});

test("links in code blocks and code spans are ignored", () => {
  const text = "`[a](a.md)`\n```md\n[b](b.md)\n```\n[c](c.md)\n";
  assert.deepEqual(linkTargets(text), ["c.md"]);
});

test("broken links are reported against the file's directory", () => {
  const file = "/repo/docs/adr/A.md";
  const present = new Set(["/repo/docs/adr/B.md", "/repo/docs/x.md", "/repo/README.md"]);
  const exists = (path) => present.has(path);
  assert.deepEqual(
    brokenLinks(file, "[b](B.md) [x](../x.md) [r](../../README.md#top)", exists),
    [],
  );
  assert.deepEqual(brokenLinks(file, "[b](B.md) [g](missing.md)", exists), [
    "/repo/docs/adr/A.md: broken link 'missing.md'",
  ]);
});

test("check walks directories, reports every broken link and returns an exit code", () => {
  // The fixture lives under work/ (never the system temp directory) and is removed afterwards.
  const dir = resolve("work/tmp/links-fixture");
  const lines = [];
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "a.md"), "[x](b.md) [y](../nope.md)\n");
  writeFileSync(join(dir, "b.md"), "no links\n");
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  writeFileSync(join(dir, "node_modules", "dep.md"), "[x](gone.md)\n");
  try {
    assert.deepEqual(markdownFiles(dir), [join(dir, "a.md"), join(dir, "b.md")]);
    assert.equal(
      check(
        [],
        () => {},
        () => {},
      ),
      0,
    ); // an explicit empty list checks nothing
    assert.equal(
      check([join(dir, "b.md")], (l) => lines.push(l)),
      0,
    );
    assert.match(lines[0], /1 Markdown files/);
    assert.equal(
      check(
        [dir, "missing-dir"],
        () => {},
        (l) => lines.push(l),
      ),
      1,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(lines.slice(1), [`${join(dir, "a.md")}: broken link '../nope.md'`]);
});
