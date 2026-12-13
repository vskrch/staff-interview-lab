import { loadContent } from "../content";
import type { SessionState } from "../types";
import { validateDecision } from "../validate";

const content = loadContent();
const card = content.cardsById.get("webhook-delivery")!;
const policy = content.policy;

const baseConfig = {
  sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  cardId: card.id,
  cardVersion: card.version,
  level: "senior" as const,
  mode: "interview" as const,
  input: "text" as const,
  durationMin: 45,
  content: content.refs,
};

function makeState(level: "senior" | "staff" = "senior"): SessionState {
  return {
    sessionId: baseConfig.sessionId,
    config: { ...baseConfig, level },
    status: "active",
    phase: "requirements",
    activeElapsedMs: 0,
    version: 1,
    revealedConstraintIds: [],
    assumptions: [],
    contradictions: [],
    graph: null,
    latestScene: null,
    latestClientSeq: -1,
    lastInterviewerAt: null,
    lastCandidateAt: null,
    lastCandidateSequence: 0,
    lastInterviewerSequence: 0,
    lastActivityAt: null,
    lastCheckinAt: null,
    phaseStartedAt: "2026-12-12T00:00:00.000Z",
    spendUsd: 0,
    hintLevels: {},
    hintCount: 0,
    assessment: null,
    endedReason: null,
    lastEventAt: "2026-12-12T00:00:00.000Z",
    pausedSince: null,
  };
}

const started = {
  v: 1,
  eventId: "11111111-1111-4111-8111-111111111111",
  sessionId: baseConfig.sessionId,
  sequence: 1,
  serverTime: "2026-12-12T00:00:00.000Z",
  type: "session_started" as const,
  payload: baseConfig,
};
const candidate = {
  v: 1,
  eventId: "22222222-2222-4222-8222-222222222222",
  sessionId: baseConfig.sessionId,
  sequence: 2,
  serverTime: "2026-12-12T00:00:10.000Z",
  type: "candidate_turn" as const,
  payload: {
    text: "I would start with the API contract and then the queue.",
    source: "text" as const,
    startedAt: "2026-12-12T00:00:05.000Z",
    endedAt: "2026-12-12T00:00:10.000Z",
  },
};

const baseDecision = {
  action: "probe" as const,
  utterance: "What happens when a delivery worker crashes mid-attempt?",
  revealConstraintIds: [] as string[],
  evidenceEventIds: [candidate.eventId],
  rationaleCode: "failure_mode" as const,
};

function validate(
  raw: unknown,
  options: { gate?: "turn" | "checkin"; level?: "senior" | "staff" } = {},
) {
  return validateDecision({
    raw,
    state: makeState(options.level),
    card,
    policy,
    events: [started, candidate],
    gate: options.gate ?? "turn",
  });
}

describe("validateDecision rule 1: schema", () => {
  it("accepts a well-formed decision", () => {
    expect(validate(baseDecision)).toEqual({
      ok: true,
      decision: baseDecision,
    });
  });

  it("rejects a transition without a phase", () => {
    const result = validate({ ...baseDecision, action: "transition" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasons.join(" ")).toContain("schema:phase");
  });

  it("rejects an utterance on a wait", () => {
    const result = validate({
      ...baseDecision,
      action: "wait",
      utterance: "hold on",
      evidenceEventIds: [],
    });
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.reasons.join(" ")).toContain("schema:utterance");
  });
});

describe("validateDecision rule 2: utterance", () => {
  it("rejects a proposal phrase, praise and a leak together", () => {
    const result = validate({
      ...baseDecision,
      utterance:
        "Well done. You should add an idempotency key to avoid duplicates.",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reasons).toContain("proposal");
      expect(result.reasons).toContain("praise");
      expect(result.reasons).toContain("leak:idempotency key");
    }
  });

  it("passes a clean probe", () => {
    expect(validate(baseDecision).ok).toBe(true);
  });
});

describe("validateDecision rule 3: ids", () => {
  it("rejects an unknown constraint", () => {
    const result = validate({ ...baseDecision, revealConstraintIds: ["nope"] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasons).toContain("constraint:unknown:nope");
  });

  it("rejects a staff-only constraint at senior level", () => {
    const staffOnly = card.constraints.find(
      (c) => c.levels?.length === 1 && c.levels[0] === "staff",
    );
    expect(staffOnly).toBeDefined();
    const result = validate({
      ...baseDecision,
      revealConstraintIds: [staffOnly!.id],
    });
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.reasons).toContain(`constraint:level:${staffOnly!.id}`);
  });

  it("rejects a missing evidence id", () => {
    const result = validate({
      ...baseDecision,
      evidenceEventIds: ["33333333-3333-4333-8333-333333333333"],
    });
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.reasons.join(" ")).toContain("evidence:unknown:");
  });

  it("rejects a ledger event id that is not a candidate_turn", () => {
    const result = validate({
      ...baseDecision,
      ledger: [
        {
          op: "assume",
          text: "retry budget is finite",
          eventIds: [started.eventId],
        },
      ],
    });
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.reasons).toContain(
        `ledger:not_candidate:${started.eventId}`,
      );
  });

  it("accepts a ledger op pointing at the candidate turn", () => {
    const result = validate({
      ...baseDecision,
      ledger: [
        {
          op: "assume",
          text: "retry budget is finite",
          eventIds: [candidate.eventId],
        },
      ],
    });
    expect(result.ok).toBe(true);
  });
});

describe("validateDecision rule 4: phases", () => {
  it("rejects a backward transition", () => {
    const result = validate({
      ...baseDecision,
      action: "transition",
      phase: "requirements",
    });
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.reasons).toContain("phase:backward:requirements");
  });

  it("accepts a forward transition", () => {
    const result = validate({
      ...baseDecision,
      action: "transition",
      phase: "estimation",
    });
    expect(result.ok).toBe(true);
  });

  it("rejects any drill transition other than wrap_up", () => {
    const drillState = {
      ...makeState(),
      phase: "estimation" as const,
      config: {
        ...makeState().config,
        mode: "drill" as const,
        focus: "sizing" as const,
        durationMin: 10,
      },
    };
    const result = validateDecision({
      raw: {
        ...baseDecision,
        action: "transition",
        phase: "api_data",
      },
      state: drillState,
      card,
      policy,
      events: [started, candidate],
      gate: "turn",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasons).toContain("phase:drill:api_data");
  });

  it("accepts a drill transition to wrap_up", () => {
    const drillState = {
      ...makeState(),
      phase: "estimation" as const,
      config: {
        ...makeState().config,
        mode: "drill" as const,
        focus: "sizing" as const,
        durationMin: 10,
      },
    };
    const result = validateDecision({
      raw: {
        ...baseDecision,
        action: "transition",
        phase: "wrap_up",
      },
      state: drillState,
      card,
      policy,
      events: [started, candidate],
      gate: "turn",
    });
    expect(result.ok).toBe(true);
  });
});

describe("validateDecision rule 5: check-in", () => {
  it("rejects a probe during a check-in", () => {
    const result = validate(baseDecision, { gate: "checkin" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasons).toContain("checkin:probe");
  });

  it("accepts a clarify with silence_checkin", () => {
    const result = validate(
      {
        ...baseDecision,
        action: "clarify",
        utterance: "Take your time. Where would you like to go next?",
        rationaleCode: "silence_checkin",
      },
      { gate: "checkin" },
    );
    expect(result.ok).toBe(true);
  });

  it("accepts a wait during a check-in", () => {
    const result = validate(
      { ...baseDecision, action: "wait", utterance: "", evidenceEventIds: [] },
      { gate: "checkin" },
    );
    expect(result.ok).toBe(true);
  });
});

describe("validateDecision deterministic reasons", () => {
  it("returns sorted unique reasons", () => {
    const result = validate({
      ...baseDecision,
      utterance: "Well done. You should add an idempotency key.",
      revealConstraintIds: ["nope"],
    });
    if (result.ok) throw new Error("expected rejection");
    expect(result.reasons).toEqual([...result.reasons].sort());
    expect(new Set(result.reasons).size).toBe(result.reasons.length);
  });
});
