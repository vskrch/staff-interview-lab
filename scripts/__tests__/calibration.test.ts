import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.cwd();
const SESSION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function event(
  sequence: number,
  type: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  return {
    v: 1,
    eventId: `${String(sequence).padStart(8, "0")}-1111-4111-8111-111111111111`,
    sessionId: SESSION,
    sequence,
    serverTime: "2026-12-12T09:00:00.000Z",
    type,
    payload,
  };
}

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "calibration-"));
  const events = [
    event(1, "session_started", {
      sessionId: SESSION,
      cardId: "webhook-delivery",
      cardVersion: 1,
      level: "senior",
      mode: "interview",
      input: "text",
      durationMin: 45,
      content: {},
    }),
    event(2, "interviewer_turn", {
      decision: {
        action: "answer",
        utterance: "Design a delivery service.",
        revealConstraintIds: [],
        evidenceEventIds: [],
        rationaleCode: "requirement_gap",
      },
      basedOnVersion: 0,
      usage: { costUsd: 0 },
    }),
    event(3, "candidate_turn", {
      text: "I would use an outbox and retry with backoff.",
      source: "text",
      startedAt: "2026-12-12T09:00:10.000Z",
      endedAt: "2026-12-12T09:00:12.000Z",
    }),
    event(4, "diagram_revision", {
      clientSeq: 1,
      scene: [],
      graph: {
        nodes: [{ id: "n1", label: "Outbox" }],
        edges: [],
        unknowns: [],
      },
    }),
    event(5, "assessment_created", {
      assessment: {
        dimensions: [
          {
            dimensionId: "sizing",
            score: 2,
            evidence: [],
            rationale: "SECRET_RATIONALE",
            drill: "SECRET_DRILL",
          },
          {
            dimensionId: "communication",
            score: null,
            evidence: [],
            rationale: "SECRET_RATIONALE_2",
            drill: "SECRET_DRILL_2",
          },
        ],
        contradictions: [],
        summary: "SECRET_SUMMARY",
        coveragePct: 30,
        overall: null,
        droppedCount: 0,
        rubricVersion: "rubric.v1",
        calibrated: false,
        model: "mock",
      },
      usage: { costUsd: 0 },
    }),
  ];
  writeFileSync(
    join(dir, `${SESSION}.jsonl`),
    `${events.map((item) => JSON.stringify(item)).join("\n")}\n`,
  );
  return dir;
}

function run(args: string[], cwd = root) {
  return spawnSync(
    process.execPath,
    [join(root, "scripts/calibration.mjs"), ...args],
    {
      cwd,
      encoding: "utf8",
    },
  );
}

describe("calibration kit", () => {
  it("writes a blind kit with no evaluator score or rationale", () => {
    const data = fixture();
    const out = mkdtempSync(join(tmpdir(), "calibration-out-"));
    try {
      const result = run(["kit", SESSION, "--data", data, "--out", out]);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("wrote 1 session kit");
      const markdown = readFileSync(join(out, `${SESSION}.md`), "utf8");
      expect(markdown).toContain("I would use an outbox");
      expect(markdown).toContain("Outbox");
      expect(markdown).toContain("## Scoring sheet");
      expect(markdown).toContain("sizing (Capacity estimation)");
      expect(markdown).not.toContain("SECRET_");
      expect(markdown.toLowerCase()).not.toContain("evaluator");
      expect(markdown).not.toContain("SECRET_SUMMARY");
      const template = JSON.parse(
        readFileSync(join(out, "scores.template.json"), "utf8"),
      ) as Record<string, Record<string, unknown>[]>;
      expect(template[SESSION]).toHaveLength(1);
      expect(template[SESSION]![0]!.sizing).toBeNull();
    } finally {
      rmSync(data, { recursive: true, force: true });
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("compare reports the median difference and null mismatch", () => {
    const data = fixture();
    const dir = mkdtempSync(join(tmpdir(), "calibration-scores-"));
    try {
      const scores = join(dir, "scores.json");
      writeFileSync(
        scores,
        JSON.stringify({
          [SESSION]: [
            { sizing: 3, communication: 3 },
            { sizing: 4, communication: null },
          ],
        }),
      );
      const result = run(["compare", scores, "--data", data]);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("sizing");
      // Humans 3 and 4 -> median 3.5; evaluator 2 -> -1.50.
      expect(result.stdout).toMatch(
        /sizing\s+\S+\s+3\.50\s+2\s+-1\.50\s+agree/,
      );
      // Human 3, evaluator null -> null mismatch.
      expect(result.stdout).toMatch(
        /communication\s+\S+\s+3\s+null\s+null\s+mismatch/,
      );
      expect(result.stdout).toContain(
        "sizing: mean difference -1.50, null mismatches 0",
      );
      expect(result.stdout).toContain(
        "communication: mean difference null, null mismatches 1",
      );
    } finally {
      rmSync(data, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails on an unknown session file", () => {
    const dir = mkdtempSync(join(tmpdir(), "calibration-empty-"));
    try {
      const result = run(["kit", SESSION, "--data", dir, "--out", dir]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("no session file");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
