#!/usr/bin/env node
/**
 * Fails on a lint suppression without a `-- reason` and on a TODO/FIXME that
 * does not cite a TD ID (SPEC §4, TECH_DEBT TD-6).
 * Usage: node scripts/check-annotations.mjs [path ...]
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_ROOTS = [
  "app",
  "components",
  "lib",
  "utils",
  "scripts",
  "tests",
  "e2e",
];
const EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  "coverage",
  "test-results",
  "playwright-report",
  ".git",
]);
// These files hold the forbidden patterns as fixtures/literals, not as code.
const SKIP_FILES = new Set(["check-annotations.mjs", "quality-gates.test.ts"]);

function* files(path) {
  const info = statSync(path);
  if (info.isDirectory()) {
    for (const entry of readdirSync(path)) {
      if (SKIP_DIRS.has(entry)) continue;
      yield* files(join(path, entry));
    }
  } else if (
    info.isFile() &&
    EXT.test(path) &&
    !SKIP_FILES.has(path.split("/").pop() ?? "")
  ) {
    yield path;
  }
}

const DISABLE = /eslint-disable(?:-next-line|-line)?\b/;
const REASON = /--\s*\S/;
const TODO = /\b(TODO|FIXME)\b/;
const TD_ID = /\bTD-\d+\b/;

function main(roots) {
  const findings = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const file of files(root)) {
      const text = readFileSync(file, "utf8");
      text.split("\n").forEach((line, index) => {
        if (DISABLE.test(line) && !REASON.test(line)) {
          findings.push(
            `${file}:${index + 1}: lint suppression without "-- reason"`,
          );
        }
        if (TODO.test(line) && !TD_ID.test(line)) {
          findings.push(`${file}:${index + 1}: TODO/FIXME without a TD ID`);
        }
      });
    }
  }
  if (findings.length > 0) {
    process.stderr.write(`check-annotations: ${findings.length} finding(s)\n`);
    for (const finding of findings) process.stderr.write(`  ${finding}\n`);
    return 1;
  }
  process.stdout.write(`check-annotations: clean (${roots.join(", ")})\n`);
  return 0;
}

const roots = process.argv.length > 2 ? process.argv.slice(2) : DEFAULT_ROOTS;
process.exit(main(roots));
