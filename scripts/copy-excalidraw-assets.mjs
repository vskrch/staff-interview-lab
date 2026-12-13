#!/usr/bin/env node
/**
 * Copy Excalidraw's fonts into `public/excalidraw-assets/fonts` so the app
 * never fetches them from a CDN (SPEC §11). Runs from `postinstall`.
 */
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(
  root,
  "node_modules",
  "@excalidraw",
  "excalidraw",
  "dist",
  "prod",
  "fonts",
);
const target = join(root, "public", "excalidraw-assets", "fonts");

if (!existsSync(source)) {
  process.stderr.write(
    `copy-excalidraw-assets: ${source} is missing; run npm install first\n`,
  );
  process.exit(1);
}

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(source, target, { recursive: true });
process.stdout.write(`copy-excalidraw-assets: fonts -> ${target}\n`);
