import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.cwd();

function copyContent(): string {
  const dir = mkdtempSync(join(tmpdir(), "lint-cards-"));
  cpSync(join(root, "content"), dir, { recursive: true });
  return dir;
}

function lint(contentRoot: string) {
  return spawnSync(process.execPath, ["scripts/lint-cards.mjs", contentRoot], {
    cwd: root,
    encoding: "utf8",
  });
}

function editCard(
  contentRoot: string,
  id: string,
  edit: (card: Record<string, unknown>) => void,
): void {
  const path = join(contentRoot, "cards", `${id}.json`);
  const card = JSON.parse(readFileSync(path, "utf8")) as Record<
    string,
    unknown
  >;
  edit(card);
  writeFileSync(path, JSON.stringify(card, null, 2));
}

describe("lint-cards", () => {
  it("passes every card in content/", () => {
    const count = readdirSync(join(root, "content", "cards")).filter((file) =>
      file.endsWith(".json"),
    ).length;
    const result = lint(join(root, "content"));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`${String(count)} cards clean`);
  });

  it("fails a card missing one hint level", () => {
    const dir = copyContent();
    try {
      editCard(dir, "webhook-delivery", (card) => {
        card.hints = (card.hints as { phase: string; level: number }[]).filter(
          (hint) => !(hint.phase === "requirements" && hint.level === 2),
        );
      });
      const result = lint(dir);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("missing hint for requirements/level 2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails a hint that contains a proposal phrase", () => {
    const dir = copyContent();
    try {
      editCard(dir, "webhook-delivery", (card) => {
        const hint = (
          card.hints as { phase: string; level: number; text: string }[]
        ).find((item) => item.phase === "requirements" && item.level === 1);
        if (!hint) throw new Error("fixture card is missing requirements/1");
        hint.text = "You should start with an outbox table.";
      });
      const result = lint(dir);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "hint requirements/1 fails checkUtterance",
      );
      expect(result.stderr).toContain("proposal");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
