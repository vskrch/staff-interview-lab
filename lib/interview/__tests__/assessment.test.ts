/** @jest-environment node */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assessSession,
  AssessmentError,
  buildEvaluatorMessages,
} from "../assessment";
import { loadContent } from "../content";
import { FakeClock, LedgerStore } from "../store";
import { openingDecision } from "../turn";
import type { SessionEvent, TextModel } from "../types";
import { createMockTextModel } from "@/lib/providers/text";

const content = loadContent();
const card = content.cardsById.get("webhook-delivery")!;
const CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CANDIDATE =
  "I would keep the outbox in the same database and drain it with workers.";

interface Harness {
  dir: string;
  clock: FakeClock;
  store: LedgerStore;
  sessionId: string;
  candidate: SessionEvent;
  cleanup: () => void;
}

async function install(options: { ended?: boolean } = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "assessment-"));
  const clock = new FakeClock("2026-12-12T09:00:00.000Z");
  const store = new LedgerStore({
    dir,
    clock,
    leaseS: 10,
    recoveryPauseS: 1e9,
  });
  const sessionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const started = randomUUID();
  await store.create(
    {
      sessionId,
      cardId: card.id,
      cardVersion: card.version,
      level: "senior",
      mode: "interview",
      input: "text",
      durationMin: 45,
      content: content.refs,
    },
    openingDecision({
      prompt: card.prompt,
      policy: content.policy,
      sessionStartedEventId: started,
    }),
    { startedEventId: started },
  );
  const candidate = await store.append(sessionId, {
    type: "candidate_turn",
    payload: {
      text: CANDIDATE,
      source: "text",
      startedAt: clock.now().toISOString(),
      endedAt: clock.now().toISOString(),
    },
    origin: "client",
    eventId: randomUUID(),
  });
  if (options.ended !== false) {
    await store.append(sessionId, {
      type: "ended",
      payload: { reason: "candidate" },
      origin: "client",
    });
  }
  return {
    dir,
    clock,
    store,
    sessionId,
    candidate,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function rawAssessment(
  overrides: { quote?: string; skipDimension?: boolean } = {},
) {
  const dimensions = content.rubric.dimensions.map((dimension) => ({
    dimensionId: dimension.id,
    score: 2,
    evidence: [
      { eventId: "", quote: overrides.quote ?? "outbox in the same database" },
    ],
    rationale: "A rationale.",
    drill: "A drill.",
  }));
  return {
    dimensions: overrides.skipDimension ? dimensions.slice(1) : dimensions,
    contradictions: [],
    summary: "A summary.",
  };
}

describe("assessSession", () => {
  it("stores the assessment and returns it without a second model call", async () => {
    const h = await install();
    try {
      const script = [rawAssessment()].map((raw) => ({
        ...raw,
        dimensions: raw.dimensions.map((dimension) => ({
          ...dimension,
          evidence: [
            {
              eventId: h.candidate.eventId,
              quote: "outbox in the same database",
            },
          ],
        })),
      }));
      const evaluator = createMockTextModel(script);
      const deps = { content, store: h.store, evaluator, model: "gpt-6.2-sol" };
      const first = await assessSession(deps, h.sessionId, CLIENT);
      expect(first.assessment.overall).toBe(2);
      expect(first.assessment.coveragePct).toBe(100);
      expect(first.assessment.rubricVersion).toBe(content.rubric.version);
      expect(first.assessment.calibrated).toBe(false);
      expect(h.store.state(h.sessionId).assessment?.overall).toBe(2);
      expect(evaluator.calls).toHaveLength(1);

      const second = await assessSession(deps, h.sessionId, CLIENT);
      expect(second.stored).toBe(true);
      expect(evaluator.calls).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  it("evaluates once when two requests race for the same session", async () => {
    const h = await install();
    try {
      let calls = 0;
      const raw = rawAssessment();
      raw.dimensions = raw.dimensions.map((dimension) => ({
        ...dimension,
        evidence: [
          {
            eventId: h.candidate.eventId,
            quote: "outbox in the same database",
          },
        ],
      }));
      const base = createMockTextModel([raw]);
      const slow: TextModel = {
        name: "slow-evaluator",
        generateObject: async (input) => {
          calls += 1;
          await new Promise((resolve) => setTimeout(resolve, 20));
          return base.generateObject(input);
        },
      };
      const deps = {
        content,
        store: h.store,
        evaluator: slow,
        model: "gpt-6.2-sol",
      };
      const [first, second] = await Promise.all([
        assessSession(deps, h.sessionId, CLIENT),
        assessSession(deps, h.sessionId, CLIENT),
      ]);
      expect(calls).toBe(1);
      expect([first.stored, second.stored].sort()).toEqual([false, true]);
      expect(first.assessment.overall).toBe(second.assessment.overall);
      expect(
        h.store
          .events(h.sessionId)
          .filter((event) => event.type === "assessment_created"),
      ).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  it("refuses an active session", async () => {
    const h = await install({ ended: false });
    try {
      const evaluator = createMockTextModel([]);
      await expect(
        assessSession(
          { content, store: h.store, evaluator, model: "gpt-6.2-sol" },
          h.sessionId,
          CLIENT,
        ),
      ).rejects.toMatchObject({ status: 409, code: "session_active" });
    } finally {
      h.cleanup();
    }
  });

  it("retries once when the dimension set is wrong", async () => {
    const h = await install();
    try {
      const fix = (raw: ReturnType<typeof rawAssessment>) => ({
        ...raw,
        dimensions: raw.dimensions.map((dimension) => ({
          ...dimension,
          evidence: [
            {
              eventId: h.candidate.eventId,
              quote: "outbox in the same database",
            },
          ],
        })),
      });
      const evaluator = createMockTextModel([
        rawAssessment({ skipDimension: true }),
        fix(rawAssessment()),
      ]);
      const result = await assessSession(
        { content, store: h.store, evaluator, model: "gpt-6.2-sol" },
        h.sessionId,
        CLIENT,
      );
      expect(evaluator.calls).toHaveLength(2);
      expect(result.assessment.dimensions).toHaveLength(
        content.rubric.dimensions.length,
      );
      expect(evaluator.calls[1]?.messages.at(-1)?.content).toContain(
        "<rejections>",
      );
    } finally {
      h.cleanup();
    }
  });

  it("shares one retry allowance across schema and evidence failures", async () => {
    const h = await install();
    try {
      const badEvidence = rawAssessment({ quote: "words that never happened" });
      const evaluator = createMockTextModel([
        rawAssessment({ skipDimension: true }),
        {
          ...badEvidence,
          dimensions: badEvidence.dimensions.map((dimension) => ({
            ...dimension,
            evidence: [
              {
                eventId: h.candidate.eventId,
                quote: "words that never happened",
              },
            ],
          })),
        },
      ]);
      const result = await assessSession(
        { content, store: h.store, evaluator, model: "gpt-6.2-sol" },
        h.sessionId,
        CLIENT,
      );
      expect(evaluator.calls).toHaveLength(2);
      expect(result.assessment.dimensions.every((d) => d.score === null)).toBe(
        true,
      );
      expect(result.assessment.dimensions[0]?.rationale).toContain(
        "evidence_rejected",
      );
    } finally {
      h.cleanup();
    }
  });

  it("retries once when evidence is dropped and keeps the retry", async () => {
    const h = await install();
    try {
      const bad = rawAssessment({ quote: "words that never happened" });
      const fixed = rawAssessment();
      const evaluator = createMockTextModel([
        {
          ...bad,
          dimensions: bad.dimensions.map((dimension) => ({
            ...dimension,
            evidence: [
              {
                eventId: h.candidate.eventId,
                quote: "words that never happened",
              },
            ],
          })),
        },
        {
          ...fixed,
          dimensions: fixed.dimensions.map((dimension) => ({
            ...dimension,
            evidence: [
              {
                eventId: h.candidate.eventId,
                quote: "outbox in the same database",
              },
            ],
          })),
        },
      ]);
      const result = await assessSession(
        { content, store: h.store, evaluator, model: "gpt-6.2-sol" },
        h.sessionId,
        CLIENT,
      );
      expect(evaluator.calls).toHaveLength(2);
      expect(result.assessment.dimensions.every((d) => d.score === 2)).toBe(
        true,
      );
      expect(evaluator.calls[1]?.messages.at(-1)?.content).toMatch(/quote:/);
    } finally {
      h.cleanup();
    }
  });

  it("keeps the first valid assessment when the retry fails", async () => {
    const h = await install();
    try {
      const bad = rawAssessment({ quote: "words that never happened" });
      const evaluator = createMockTextModel([
        {
          ...bad,
          dimensions: bad.dimensions.map((dimension) => ({
            ...dimension,
            score: null,
            evidence: [
              {
                eventId: h.candidate.eventId,
                quote: "words that never happened",
              },
            ],
          })),
        },
        { dimensions: [], contradictions: [], summary: "x" },
      ]);
      const result = await assessSession(
        { content, store: h.store, evaluator, model: "gpt-6.2-sol" },
        h.sessionId,
        CLIENT,
      );
      expect(evaluator.calls).toHaveLength(2);
      expect(result.assessment.dimensions).toHaveLength(
        content.rubric.dimensions.length,
      );
    } finally {
      h.cleanup();
    }
  });

  it("prices the evaluator call from content/pricing.json", async () => {
    const h = await install();
    try {
      const evaluator = createMockTextModel([
        {
          ...rawAssessment(),
          dimensions: rawAssessment().dimensions.map((dimension) => ({
            ...dimension,
            evidence: [
              {
                eventId: h.candidate.eventId,
                quote: "outbox in the same database",
              },
            ],
          })),
        },
      ]);
      const result = await assessSession(
        { content, store: h.store, evaluator, model: "gpt-6.2-sol" },
        h.sessionId,
        CLIENT,
      );
      expect(result.usage.costUsd).toBe(0);
    } finally {
      h.cleanup();
    }
  });
});

describe("buildEvaluatorMessages", () => {
  it("puts the card, rubric, transcript and diagrams in tagged sections", async () => {
    const h = await install();
    try {
      const messages = buildEvaluatorMessages({
        content,
        state: h.store.state(h.sessionId),
        events: h.store.events(h.sessionId),
      });
      expect(messages[0]?.role).toBe("system");
      expect(messages[0]?.content).toContain("Evaluator prompt");
      const body = messages[1]?.content ?? "";
      expect(body).toContain("<card>");
      expect(body).toContain("<rubric>");
      expect(body).toContain("<transcript>");
      expect(body).toContain(`[${h.candidate.eventId}] candidate:`);
      expect(body).toContain("<diagrams>");
      expect(body).toContain("<ledger>");
    } finally {
      h.cleanup();
    }
  });

  it("adds the rejection list on a retry", async () => {
    const h = await install();
    try {
      const messages = buildEvaluatorMessages({
        content,
        state: h.store.state(h.sessionId),
        events: h.store.events(h.sessionId),
        rejections: ["sizing:quote:not_substring"],
      });
      expect(messages[1]?.content).toContain(
        "<rejections>sizing:quote:not_substring</rejections>",
      );
    } finally {
      h.cleanup();
    }
  });
});

describe("AssessmentError", () => {
  it("carries a status and code", () => {
    const error = new AssessmentError(409, "session_active", "no");
    expect(error.status).toBe(409);
    expect(error.code).toBe("session_active");
  });
});
