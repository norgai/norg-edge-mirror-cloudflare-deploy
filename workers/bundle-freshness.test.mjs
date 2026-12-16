/**
 * build.mjs — the committed bundle is exactly what the committed source builds.
 *
 * Run with: node --test workers/bundle-freshness.test.mjs
 *
 * Builds a copy of the repo, so the working tree is never rewritten. Like the
 * build itself, it needs npx to find the pinned esbuild.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("node build.mjs leaves src/ unchanged", { timeout: 120_000 }, () => {
  // realpath: esbuild writes module paths relative to the working directory.
  const copy = realpathSync(mkdtempSync(join(tmpdir(), "edge-bundle-")));
  try {
    for (const entry of ["build.mjs", "package.json", "src", "workers"]) {
      cpSync(join(ROOT, entry), join(copy, entry), { recursive: true });
    }
    execFileSync(process.execPath, ["build.mjs"], { cwd: copy, stdio: "pipe" });
    // AC25: "When `node build.mjs` runs, Then `src/` is unchanged"
    const files = readdirSync(join(ROOT, "src")).sort();
    assert.deepEqual(readdirSync(join(copy, "src")).sort(), files);
    for (const file of files) {
      const same = readFileSync(join(copy, "src", file)).equals(readFileSync(join(ROOT, "src", file)));
      assert.ok(same, `src/${file} is stale - run: npm run build && git add src/`);
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});
