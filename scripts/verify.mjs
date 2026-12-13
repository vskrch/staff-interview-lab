#!/usr/bin/env node
/**
 * The single quality gate (SPEC §4, PLAN T2). No paid calls, no egress.
 * Steps: typecheck, lint, format, Jest + coverage, Python oracle, egress-guarded
 * build, bundle secret scan, annotation check, Playwright e2e when configured.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const started = Date.now();
const egressDir = mkdtempSync(join(tmpdir(), "egress-"));
const egressLog = join(egressDir, "egress.log");

function run(name, command, args, env = {}) {
  const step = Date.now();
  process.stdout.write(`\n▶ ${name}\n`);
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  const seconds = ((Date.now() - step) / 1000).toFixed(1);
  if (result.status !== 0) {
    process.stderr.write(`\n✗ ${name} failed after ${seconds}s\n`);
    process.exit(result.status ?? 1);
  }
  process.stdout.write(`✓ ${name} (${seconds}s)\n`);
}

run("typecheck", "npx", ["tsc", "--noEmit"]);
run("lint", "npx", ["eslint", ".", "--max-warnings", "0"]);
run("format check", "npx", ["prettier", "--check", "."]);
run("jest + coverage", "npx", ["jest", "--ci", "--coverage"]);
run("policy oracle (python)", "python3", ["docs/reference/test_policy.py"]);
run("content cards", "node", [
  "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
  "scripts/lint-cards.mjs",
]);

run("next build under egress guard", "npm", ["run", "build"], {
  NODE_OPTIONS: `--require=${join(root, "scripts", "deny-egress.cjs")}`,
  EGRESS_LOG: egressLog,
});

const egress = existsSync(egressLog)
  ? readFileSync(egressLog, "utf8").trim()
  : "";
if (egress !== "") {
  process.stderr.write(
    `\n✗ egress guard recorded outbound connections:\n${egress}\n`,
  );
  rmSync(egressDir, { recursive: true, force: true });
  process.exit(1);
}
process.stdout.write("✓ egress guard: no outbound connections\n");
rmSync(egressDir, { recursive: true, force: true });

run("client bundle secret scan", "node", [
  "scripts/scan-bundle-secrets.mjs",
  ".next/static",
]);
run("annotation check", "node", ["scripts/check-annotations.mjs"]);

if (existsSync(join(root, "playwright.config.ts"))) {
  const e2eDir = mkdtempSync(join(tmpdir(), "egress-e2e-"));
  const e2eLog = join(e2eDir, "egress.log");
  run("playwright e2e", "npx", ["playwright", "test"], {
    NODE_OPTIONS: `--require=${join(root, "scripts", "deny-egress.cjs")}`,
    EGRESS_LOG: e2eLog,
  });
  const logged = existsSync(e2eLog) ? readFileSync(e2eLog, "utf8").trim() : "";
  if (logged !== "") {
    process.stderr.write(
      `\n✗ e2e server made outbound connections:\n${logged}\n`,
    );
    rmSync(e2eDir, { recursive: true, force: true });
    process.exit(1);
  }
  rmSync(e2eDir, { recursive: true, force: true });
  process.stdout.write("✓ e2e server: no outbound connections\n");
} else {
  process.stdout.write("\n• playwright e2e: not configured yet (T8)\n");
}

const total = ((Date.now() - started) / 1000).toFixed(1);
process.stdout.write(`\nverify: green in ${total}s\n`);
