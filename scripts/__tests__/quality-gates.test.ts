import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.cwd();

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "quality-gate-"));
}

function node(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function npx(args: string[]) {
  return spawnSync("npx", args, { cwd: root, encoding: "utf8" });
}

describe("scan-bundle-secrets", () => {
  it("fails on a bundle holding a fake sk-proj key", () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, "chunk.js"), 'const k = "sk-proj-AbCdEf123456";');
      const result = node(["scripts/scan-bundle-secrets.mjs", dir]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("openai project key");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes on a clean bundle", () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, "chunk.js"), "export const answer = 42;");
      const result = node(["scripts/scan-bundle-secrets.mjs", dir]);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("clean");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not flag a mask class or a framework constant", () => {
    const dir = tempDir();
    try {
      writeFileSync(
        join(dir, "chunk.js"),
        'const a = "mask-no-clip"; const b = PAGE_SEGMENT_KEY; const c = "task-runner";',
      );
      const result = node(["scripts/scan-bundle-secrets.mjs", dir]);
      expect(result.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("flags a process.env reference to a secret-like variable", () => {
    const dir = tempDir();
    try {
      writeFileSync(
        join(dir, "chunk.js"),
        "const k = process.env.OPENAI_API_KEY;",
      );
      const result = node(["scripts/scan-bundle-secrets.mjs", dir]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("secret env name");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("check-annotations", () => {
  it("fails on a lint suppression without a reason", () => {
    const dir = tempDir();
    try {
      const comment = ["// eslint", "-disable-next-line no-console"].join("");
      writeFileSync(join(dir, "a.ts"), `${comment}\nconsole.log(1);\n`);
      const result = node(["scripts/check-annotations.mjs", dir]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('without "-- reason"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails on a bare TODO", () => {
    const dir = tempDir();
    try {
      writeFileSync(
        join(dir, "a.ts"),
        `// ${["TO", "DO"].join("")}: fix this\n`,
      );
      const result = node(["scripts/check-annotations.mjs", dir]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("without a TD ID");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes on annotated lines", () => {
    const dir = tempDir();
    try {
      const comment = [
        "// eslint",
        "-disable-next-line no-console -- fixture reason",
      ].join("");
      const todo = ["// TO", "DO TD-1: tracked"].join("");
      writeFileSync(
        join(dir, "a.ts"),
        `${comment}\nconsole.log(1);\n${todo}\n`,
      );
      const result = node(["scripts/check-annotations.mjs", dir]);
      expect(result.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("lib/interview framework ban", () => {
  it("fails lint on a React import under lib/interview", () => {
    const file = join(root, "lib", "interview", "lint-fixture.tsx");
    try {
      writeFileSync(
        file,
        'import { useState } from "react";\nexport const value = useState;\n',
      );
      const result = npx([
        "eslint",
        "--no-cache",
        "lib/interview/lint-fixture.tsx",
      ]);
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).toContain("framework-free");
    } finally {
      if (existsSync(file)) rmSync(file);
    }
  });
});

describe("deny-egress guard", () => {
  it("blocks and logs a fetch to a non-loopback host", () => {
    const dir = tempDir();
    const log = join(dir, "egress.log");
    try {
      const result = node(
        [
          "--require",
          join(root, "scripts", "deny-egress.cjs"),
          "-e",
          "fetch('https://example.com')",
        ],
        { EGRESS_LOG: log },
      );
      expect(result.status).not.toBe(0);
      expect(existsSync(log)).toBe(true);
      expect(readFileSync(log, "utf8")).toContain("example.com");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
