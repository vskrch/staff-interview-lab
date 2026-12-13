import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Start every run with no sessions; the temp dir is never a real data/ dir. */
export default function globalSetup(): void {
  rmSync(join(tmpdir(), "interview-lab-e2e-data"), {
    recursive: true,
    force: true,
  });
}
