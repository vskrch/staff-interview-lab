import { loadContent } from "../content";
import {
  AssessmentSchemaError,
  evidenceIssue,
  validateAssessment,
} from "../evaluate";
import type { Evidence, SessionEvent } from "../types";

const content = loadContent();
const policy = content.policy;
const rubric = content.rubric;
const card = content.cardsById.get("webhook-delivery")!;

const sessionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const started: SessionEvent = {
  v: 1,
  eventId: "11111111-1111-4111-8111-111111111111",
  sessionId,
  sequence: 1,
  serverTime: "2026-12-12T00:00:00.000Z",
  type: "session_started",
  payload: {
    sessionId,
    cardId: card.id,
    cardVersion: card.version,
    level: "staff",
    mode: "interview",
    input: "text",
    durationMin: 45,
    content: content.refs,
  },
};
const candidate: SessionEvent = {
  v: 1,
  eventId: "22222222-2222-4222-8222-222222222222",
  sessionId,
  sequence: 2,
  serverTime: "2026-12-12T00:01:00.000Z",
  type: "candidate_turn",
  payload: {
    text: "An outbox with an idempotent receiver keeps delivery exactly once in practice.",
    source: "text",
    startedAt: "2026-12-12T00:00:50.000Z",
    endedAt: "2026-12-12T00:01:00.000Z",
  },
};
const diagram: SessionEvent = {
  v: 1,
  eventId: "33333333-3333-4333-8333-333333333333",
  sessionId,
  sequence: 3,
  serverTime: "2026-12-12T00:02:00.000Z",
  type: "diagram_revision",
  payload: {
    clientSeq: 4,
    scene: [],
    graph: {
      nodes: [
        { id: "n1", label: "Outbox" },
        { id: "n2", label: "Delivery workers" },
      ],
      edges: [{ from: "n1", to: "n2", direction: "forward", label: "dequeue" }],
      unknowns: [],
    },
  },
};
const events = [started, candidate, diagram];

function dimension(id: string, score: number | null, evidence: unknown[]) {
  return {
    dimensionId: id,
    score,
    evidence,
    rationale: `Rationale for ${id}`,
    drill: `Drill for ${id}`,
  };
}

function allDimensions(
  overrides: Record<string, { score: number | null; evidence: unknown[] }> = {},
) {
  return rubric.dimensions.map((d) => {
    const override = overrides[d.id];
    return dimension(
      d.id,
      override ? override.score : 2,
      override
        ? override.evidence
        : [{ eventId: candidate.eventId, quote: "idempotent receiver" }],
    );
  });
}

function raw(
  overrides: Record<string, { score: number | null; evidence: unknown[] }> = {},
) {
  return {
    dimensions: allDimensions(overrides),
    contradictions: [
      { eventIds: [candidate.eventId], repaired: true },
      { eventIds: ["44444444-4444-4444-8444-444444444444"], repaired: false },
    ],
    summary: "A solid staff-level session with one gap.",
  };
}

function validate(
  overrides: Record<string, { score: number | null; evidence: unknown[] }> = {},
) {
  return validateAssessment({
    raw: raw(overrides),
    rubric,
    policy,
    events,
    model: "gpt-6.2-sol",
    rubricVersion: rubric.version,
    calibrated: false,
  });
}

describe("dimension identity", () => {
  it("rejects a missing dimension", () => {
    const value = raw();
    value.dimensions = value.dimensions.slice(1);
    expect(() =>
      validateAssessment({
        raw: value,
        rubric,
        policy,
        events,
        model: "m",
        rubricVersion: rubric.version,
        calibrated: false,
      }),
    ).toThrow(AssessmentSchemaError);
    try {
      validateAssessment({
        raw: value,
        rubric,
        policy,
        events,
        model: "m",
        rubricVersion: rubric.version,
        calibrated: false,
      });
    } catch (error) {
      expect((error as AssessmentSchemaError).reasons).toContain(
        `missing_dimension:${rubric.dimensions[0]!.id}`,
      );
    }
  });

  it("rejects a duplicate dimension", () => {
    const value = raw();
    value.dimensions[1] = value.dimensions[0]!;
    expect(() =>
      validateAssessment({
        raw: value,
        rubric,
        policy,
        events,
        model: "m",
        rubricVersion: rubric.version,
        calibrated: false,
      }),
    ).toThrow(AssessmentSchemaError);
  });

  it("accepts exactly the rubric dimensions and aggregates", () => {
    const result = validate();
    expect(result.assessment.dimensions).toHaveLength(rubric.dimensions.length);
    expect(result.assessment.coveragePct).toBe(100);
    expect(result.assessment.overall).toBeCloseTo(2, 6);
    expect(result.assessment.calibrated).toBe(false);
  });
});

describe("evidence validation", () => {
  it("drops a quote that is too short or not in the event", () => {
    const result = validate({
      requirements: {
        score: 3,
        evidence: [
          { eventId: candidate.eventId, quote: "the" },
          { eventId: candidate.eventId, quote: "not in the transcript" },
          { eventId: candidate.eventId, quote: "idempotent receiver" },
        ],
      },
    });
    const dimension = result.assessment.dimensions.find(
      (d) => d.dimensionId === "requirements",
    )!;
    expect(dimension.evidence).toHaveLength(1);
    expect(result.droppedCount).toBe(2);
  });

  it("drops an evidence item whose event does not exist", () => {
    const result = validate({
      sizing: {
        score: 2,
        evidence: [
          { eventId: "99999999-9999-4999-8999-999999999999", quote: "numbers" },
          { eventId: candidate.eventId, quote: "idempotent receiver" },
        ],
      },
    });
    expect(result.reasons.join(" ")).toContain("unknown_event");
    expect(result.droppedCount).toBe(1);
  });

  it("validates diagram node and edge evidence", () => {
    const result = validate({
      architecture: {
        score: 4,
        evidence: [
          { eventId: diagram.eventId, node: "Outbox" },
          {
            eventId: diagram.eventId,
            edge: { from: "Outbox", to: "Delivery workers" },
          },
          { eventId: diagram.eventId, node: "Not there" },
          { eventId: candidate.eventId, node: "Outbox" },
        ],
      },
    });
    const dimension = result.assessment.dimensions.find(
      (d) => d.dimensionId === "architecture",
    )!;
    expect(dimension.evidence).toHaveLength(2);
    expect(result.droppedCount).toBe(2);
    expect(result.reasons.join(" ")).toContain("not_diagram");
    expect(result.reasons.join(" ")).toContain("node:Not there");
  });

  it("respects edge direction when validating diagram evidence", () => {
    type DiagramEvent = Extract<SessionEvent, { type: "diagram_revision" }>;
    const graphEvent = (
      direction: "forward" | "backward" | "both" | "none",
    ): DiagramEvent => ({
      ...diagram,
      payload: {
        clientSeq: 4,
        scene: [],
        graph: {
          nodes: [
            { id: "n1", label: "Outbox" },
            { id: "n2", label: "Delivery workers" },
          ],
          edges: [{ from: "n1", to: "n2", direction, label: "dequeue" }],
          unknowns: [],
        },
      },
    });
    const issue = (
      direction: "forward" | "backward" | "both" | "none",
      from: string,
      to: string,
    ): string | null => {
      const event = graphEvent(direction);
      return evidenceIssue(
        { eventId: event.eventId, edge: { from, to } },
        new Map([[event.eventId, event]]),
        [event],
        policy,
      );
    };

    expect(issue("forward", "Outbox", "Delivery workers")).toBeNull();
    expect(issue("forward", "Delivery workers", "Outbox")).toContain("edge:");
    expect(issue("backward", "Delivery workers", "Outbox")).toBeNull();
    expect(issue("backward", "Outbox", "Delivery workers")).toContain("edge:");
    expect(issue("both", "Delivery workers", "Outbox")).toBeNull();
    expect(issue("none", "Outbox", "Delivery workers")).toBeNull();
  });

  it("withholds a score when every evidence item is rejected", () => {
    const result = validate({
      sizing: {
        score: 3,
        evidence: [{ eventId: candidate.eventId, quote: "a" }],
      },
    });
    const dimension = result.assessment.dimensions.find(
      (d) => d.dimensionId === "sizing",
    )!;
    expect(dimension.score).toBeNull();
    expect(dimension.rationale).toContain("[evidence_rejected]");
    expect(result.assessment.overall).not.toBeNull();
  });

  it("keeps a null score with no evidence", () => {
    const result = validate({
      sizing: { score: null, evidence: [] },
    });
    const dimension = result.assessment.dimensions.find(
      (d) => d.dimensionId === "sizing",
    )!;
    expect(dimension.score).toBeNull();
    expect(dimension.rationale).not.toContain("[evidence_rejected]");
  });
});

describe("drill dimension set", () => {
  const focus = "sizing";
  const two = {
    dimensions: [
      dimension(focus, 2, [
        { eventId: candidate.eventId, quote: "idempotent receiver" },
      ]),
      dimension("communication", 2, [
        { eventId: candidate.eventId, quote: "idempotent receiver" },
      ]),
    ],
    contradictions: [],
    summary: "A focused sizing drill.",
  };

  it("accepts exactly the focus dimension and communication", () => {
    const result = validateAssessment({
      raw: two,
      rubric,
      policy,
      events,
      model: "m",
      rubricVersion: rubric.version,
      calibrated: false,
      expectedDimensionIds: [focus, "communication"],
    });
    expect(result.assessment.dimensions.map((d) => d.dimensionId)).toEqual([
      focus,
      "communication",
    ]);
    expect(result.assessment.overall).toBeNull();
  });

  it("rejects a full-rubric answer in a drill", () => {
    expect(() =>
      validateAssessment({
        raw: raw(),
        rubric,
        policy,
        events,
        model: "m",
        rubricVersion: rubric.version,
        calibrated: false,
        expectedDimensionIds: [focus, "communication"],
      }),
    ).toThrow(AssessmentSchemaError);
  });
});

describe("contradictions and aggregation", () => {
  it("drops contradictions citing unknown events", () => {
    const result = validate();
    expect(result.assessment.contradictions).toHaveLength(1);
    expect(result.assessment.contradictions[0]!.repaired).toBe(true);
  });

  it("withholds the overall below the coverage threshold", () => {
    const overrides: Record<
      string,
      { score: number | null; evidence: unknown[] }
    > = {};
    for (const d of rubric.dimensions)
      overrides[d.id] = { score: null, evidence: [] };
    overrides.requirements = {
      score: 3,
      evidence: [{ eventId: candidate.eventId, quote: "idempotent receiver" }],
    };
    const result = validate(overrides);
    expect(result.assessment.coveragePct).toBeLessThan(rubric.minCoveragePct);
    expect(result.assessment.overall).toBeNull();
  });

  it("evidenceIssue is exported for retry lists", () => {
    const evidence: Evidence = {
      eventId: candidate.eventId,
      quote: "idempotent receiver",
    };
    const eventsById = new Map(events.map((e) => [e.eventId, e]));
    expect(evidenceIssue(evidence, eventsById, events, policy)).toBeNull();
  });
});
