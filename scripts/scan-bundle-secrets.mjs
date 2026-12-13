#!/usr/bin/env node
/**
 * Fails when the built client bundle contains a long-lived secret or a
 * reference to a secret-like env name (SPEC §11, PLAN T2).
 * Usage: node scripts/scan-bundle-secrets.mjs <dir> [...more]
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SECRET_PATTERNS = [
  // A key token starts a word: "mask-no-clip" must not look like "sk-...".
  { name: "openai key", re: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{8,}/ },
  {
    name: "openai project key",
    re: /(?<![A-Za-z0-9_-])sk-proj-[A-Za-z0-9_-]{8,}/,
  },
  { name: "google api key", re: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{20,}/ },
  { name: "private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  // Only env-style reads of a secret-like name; a constant such as
  // PAGE_SEGMENT_KEY is not an environment variable.
  {
    name: "secret env name",
    re: /(?:process\.env|\benv)\s*[.[]\s*["']?[A-Z][A-Z0-9_]*(?:_KEY|_SECRET|_TOKEN)\b/,
  },
];

// TD-21: @excalidraw/excalidraw ships its public Firebase *web* config in the
// bundle. A Firebase web API key is a client identifier, not a secret, and the
// app never enables Excalidraw collaboration. Redacted before scanning so the
// rest of the bundle is still checked.
const VENDORED_PUBLIC_CONFIG = ["AIzaSyAd15pYlMci_xIp9ko6wkEsDzAAA0Dn0RU"];

const TEXT_EXT = /\.(?:js|mjs|cjs|css|html|json|txt|map|wasm|svg)$/i;
const MAX_BYTES = 8 * 1024 * 1024;

function* files(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const info = statSync(path);
    if (info.isDirectory()) yield* files(path);
    else if (info.isFile()) yield path;
  }
}

function main(roots) {
  const findings = [];
  for (const root of roots) {
    let info;
    try {
      info = statSync(root);
    } catch {
      findings.push(`${root}: path does not exist`);
      continue;
    }
    if (!info.isDirectory()) {
      findings.push(`${root}: not a directory`);
      continue;
    }
    for (const file of files(root)) {
      if (!TEXT_EXT.test(file)) continue;
      if (statSync(file).size > MAX_BYTES) continue;
      let text;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      for (const literal of VENDORED_PUBLIC_CONFIG) {
        text = text.split(literal).join("[vendored-public-config]");
      }
      for (const { name, re } of SECRET_PATTERNS) {
        const match = re.exec(text);
        if (match) {
          const before = text.slice(0, match.index);
          const line = before.split("\n").length;
          findings.push(`${file}:${line}: ${name}`);
        }
      }
    }
  }
  if (findings.length > 0) {
    process.stderr.write(
      `scan-bundle-secrets: ${findings.length} finding(s)\n`,
    );
    for (const finding of findings) process.stderr.write(`  ${finding}\n`);
    return 1;
  }
  process.stdout.write(`scan-bundle-secrets: clean (${roots.join(", ")})\n`);
  return 0;
}

const roots = process.argv.slice(2);
if (roots.length === 0) {
  process.stderr.write(
    "usage: node scripts/scan-bundle-secrets.mjs <dir> [...]\n",
  );
  process.exit(2);
}
process.exit(main(roots));
