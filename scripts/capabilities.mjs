/** Writes the generated capability matrix into docs/RELEASE_REPORT.md. */
import { readFileSync, writeFileSync } from "node:fs";
import {
  PROVIDER_CAPABILITIES,
  capabilityMatrix,
} from "../lib/providers/capabilities.ts";

const file = "docs/RELEASE_REPORT.md";
const text = readFileSync(file, "utf8");
const begin = "<!-- capabilities:begin -->";
const end = "<!-- capabilities:end -->";
const start = text.indexOf(begin);
const stop = text.indexOf(end);
if (start < 0 || stop < start) {
  console.error(`capabilities: ${file} is missing its markers`);
  process.exit(1);
}
const next = `${text.slice(0, start + begin.length)}\n${capabilityMatrix()}\n${text.slice(stop)}`;
writeFileSync(file, next);
console.log(
  `capabilities: ${String(PROVIDER_CAPABILITIES.length)} implementations written`,
);
