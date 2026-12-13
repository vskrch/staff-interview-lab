import {
  applyEvent,
  elapsedMsAt,
  fold,
  hasType,
  lastSequence,
  payloadOf,
  stateAt,
} from "../fold";
import type {
  Assessment,
  EventPayloadMap,
  EventType,
  SessionConfig,
  SessionEvent,
  TurnDecision,
} from "../types";

const SESSION_ID = "0192f0a0-0000-4000-8000-000000000001";
const BASE = "2026-12-12T10:00:00.000Z";

function at(offsetMs: number): string {
  return new Date(Date.parse(BASE) + offsetMs).toISOString();
}

let sequence = 0;
let offset = 0;

beforeEach(() => {
  sequence = 0;
  offset = 0;
});

function uuid(value: number): string {
  return `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
}

function make<K extends EventType>(
  type: K,
  payload: EventPayloadMap[K],
  options: { offset?: number; eventId?: string } = {},
): SessionEvent {
  const offsetMs = options.offset ?? offset;
  offset = offsetMs;
  sequence += 1;
  return {
    v: 1,
    eventId: options.eventId ?? uuid(sequence),
    sessionId: SESSION_ID,
    sequence,
    serverTime: at(offsetMs),
    type,
    payload,
  } as SessionEvent;
}

function config(): SessionConfig {
  return {
    sessionId: SESSION_ID,
    cardId: "webhook-delivery",
    cardVersion: 1,
    level: "staff",
    mode: "interview",
    input: "text",
    durationMin: 45,
    content: {
      interviewerPrompt: { version: "1", hash: "h1" },
      evaluatorPrompt: { version: "1", hash: "h2" },
      rubric: { version: "rubric.v1", hash: "h3" },
      policy: { version: "policy.v1", hash: "h4" },
    },
  };
}

function started(options: { offset?: number } = {}): SessionEvent {
  // A session always starts at offset 0 unless a test says otherwise; `make`
  // otherwise reuses the offset of the previous event in the same test.
  return make("session_started", config(), {
    ...options,
    offset: options.offset ?? 0,
  });
}

function candidate(
  text = "We need to page on-call.",
  options: { offset?: number } = {},
): SessionEvent {
  return make(
    "candidate_turn",
    {
      text,
      source: "text",
      startedAt: at(options.offset ?? offset),
      endedAt: at(options.offset ?? offset),
    },
    options,
  );
}

function baseDecision(overrides: Partial<TurnDecision> = {}): TurnDecision {
  return {
    action: "probe",
    utterance: "What happens when the worker dies?",
    revealConstraintIds: [],
    evidenceEventIds: [uuid(900)],
    rationaleCode: "failure_mode",
    ...overrides,
  };
}

function turn(
  options: {
    costUsd?: number;
    decision?: Partial<TurnDecision>;
    offset?: number;
  } = {},
): SessionEvent {
  return make(
    "interviewer_turn",
    {
      decision: baseDecision(options.decision),
      basedOnVersion: 0,
      usage: { costUsd: options.costUsd ?? 0.01 },
    },
    { offset: options.offset },
  );
}

function assessment(): Assessment {
  return {
    dimensions: [],
    contradictions: [],
    summary: "Sparse.",
    coveragePct: 0,
    overall: null,
    droppedCount: 0,
    rubricVersion: "rubric.v1",
    calibrated: false,
    model: "mock",
  };
}

describe("fold determinism and guards", () => {
  it("folds the same events to deep-equal states", () => {
    const events = [
      started(),
      candidate("Start with requirements.", { offset: 1_000 }),
      turn({ offset: 2_000 }),
      make(
        "phase_changed",
        { from: "requirements", to: "estimation", reason: "decision" },
        { offset: 3_000 },
      ),
    ];

    expect(fold(events)).toEqual(fold(events));
    expect(fold(events)).not.toBe(fold(events));
  });

  it("rejects an empty ledger", () => {
    expect(() => fold([])).toThrow("Cannot fold an empty ledger");
  });

  it("requires session_started first", () => {
    expect(() => fold([candidate()])).toThrow(
      "The first event must be session_started",
    );
  });

  it("rejects an invalid timestamp", () => {
    const bad = { ...candidate(), serverTime: "not-a-date" };

    expect(() => fold([started(), bad])).toThrow("Invalid timestamp");
  });

  it("starts active in the requirements phase", () => {
    const state = fold([started()]);

    expect(state).toMatchObject({
      sessionId: SESSION_ID,
      status: "active",
      phase: "requirements",
      version: 1,
      activeElapsedMs: 0,
      spendUsd: 0,
      hintCount: 0,
      pausedSince: null,
    });
  });
});

describe("activeElapsedMs", () => {
  it("excludes a paused interval", () => {
    const paused = fold([
      started(),
      candidate("Start.", { offset: 10_000 }),
      make("paused", { reason: "candidate" }, { offset: 40_000 }),
      make("resumed", {}, { offset: 70_000 }),
      make("ended", { reason: "time" }, { offset: 75_000 }),
    ]);
    const unpaused = fold([
      started(),
      candidate("Start.", { offset: 10_000 }),
      make("ended", { reason: "time" }, { offset: 75_000 }),
    ]);

    expect(paused.activeElapsedMs).toBe(45_000);
    expect(unpaused.activeElapsedMs).toBe(75_000);
    expect(unpaused.activeElapsedMs - paused.activeElapsedMs).toBe(30_000);
  });

  it("starts the pause at effectiveAt when present", () => {
    const state = fold([
      started(),
      candidate("Start.", { offset: 10_000 }),
      make(
        "paused",
        { reason: "recovery", effectiveAt: at(30_000) },
        { offset: 40_000 },
      ),
    ]);

    expect(state.activeElapsedMs).toBe(30_000);
    expect(state.pausedSince).toBe(at(30_000));
    expect(state.status).toBe("paused");
  });

  it("never subtracts time when effectiveAt precedes the last event", () => {
    const state = fold([
      started(),
      candidate("Start.", { offset: 10_000 }),
      make(
        "paused",
        { reason: "recovery", effectiveAt: at(5_000) },
        { offset: 10_000 },
      ),
    ]);

    expect(state.activeElapsedMs).toBe(10_000);
    expect(state.pausedSince).toBe(at(5_000));
  });

  it("does not double count a pause that arrives while paused", () => {
    const state = fold([
      started(),
      candidate("Start.", { offset: 5_000 }),
      make("paused", { reason: "candidate" }, { offset: 10_000 }),
      make("paused", { reason: "candidate" }, { offset: 20_000 }),
    ]);

    expect(state.activeElapsedMs).toBe(10_000);
    expect(state.pausedSince).toBe(at(20_000));
  });

  it("adds no paused time when the session ends while paused", () => {
    const state = fold([
      started(),
      make("paused", { reason: "candidate" }, { offset: 10_000 }),
      make("ended", { reason: "candidate" }, { offset: 20_000 }),
    ]);

    expect(state.activeElapsedMs).toBe(10_000);
    expect(state.status).toBe("ended");
    expect(state.pausedSince).toBeNull();
  });

  it("counts the open interval when a live clock is passed", () => {
    const events = [started(), candidate("Start.", { offset: 10_000 })];

    expect(fold(events, new Date(at(30_000))).activeElapsedMs).toBe(30_000);
    expect(
      fold(
        [
          ...events,
          make("paused", { reason: "candidate" }, { offset: 20_000 }),
        ],
        new Date(at(30_000)),
      ).activeElapsedMs,
    ).toBe(20_000);
    expect(
      fold(
        [...events, make("ended", { reason: "time" }, { offset: 20_000 })],
        new Date(at(30_000)),
      ).activeElapsedMs,
    ).toBe(20_000);
  });

  it("reports elapsed time at a live instant", () => {
    const active = fold([started(), candidate("Start.", { offset: 10_000 })]);
    const paused = fold([
      started(),
      candidate("Start.", { offset: 10_000 }),
      make("paused", { reason: "candidate" }, { offset: 20_000 }),
    ]);

    expect(elapsedMsAt(active, new Date(at(30_000)))).toBe(30_000);
    expect(elapsedMsAt(active, new Date(at(5_000)))).toBe(10_000);
    expect(elapsedMsAt(paused, new Date(at(30_000)))).toBe(20_000);
  });
});

describe("spendUsd", () => {
  it("sums usage on every provider-carrying event", () => {
    const state = fold([
      started(),
      candidate("Start.", { offset: 1_000 }),
      turn({ costUsd: 0.25, offset: 2_000 }),
      make(
        "decision_rejected",
        { reasons: ["praise"], raw: {}, attempt: 1, usage: { costUsd: 0.1 } },
        { offset: 3_000 },
      ),
      make(
        "provider_event",
        { kind: "usage", detail: {}, usage: { costUsd: 0.05 } },
        { offset: 4_000 },
      ),
      make(
        "provider_event",
        { kind: "latency", detail: {} },
        { offset: 5_000 },
      ),
      make("ended", { reason: "time" }, { offset: 6_000 }),
      make(
        "assessment_created",
        { assessment: assessment(), usage: { costUsd: 0.5 } },
        { offset: 7_000 },
      ),
    ]);

    expect(state.spendUsd).toBeCloseTo(0.9, 10);
  });

  it("counts nothing for events without usage", () => {
    const state = fold([
      started(),
      candidate("Start.", { offset: 1_000 }),
      make("provider_event", { kind: "error", detail: {} }, { offset: 2_000 }),
    ]);

    expect(state.spendUsd).toBe(0);
  });
});

describe("assumptions", () => {
  it("records, retracts by text and retracts by event id", () => {
    const first = uuid(101);
    const second = uuid(102);
    const third = uuid(103);
    const retracted = fold([
      started(),
      make(
        "assumption_recorded",
        { text: "At-least-once delivery.", eventIds: [first] },
        { offset: 1_000 },
      ),
      make(
        "assumption_recorded",
        { text: "One region is enough.", eventIds: [second] },
        { offset: 2_000 },
      ),
      make(
        "assumption_retracted",
        { text: "At-least-once delivery.", eventIds: [uuid(104)] },
        { offset: 3_000 },
      ),
    ]);

    expect(retracted.assumptions.map((a) => a.text)).toEqual([
      "One region is enough.",
    ]);
    expect(retracted.assumptions[0]?.eventIds).toEqual([second]);

    const byEventId = fold([
      started(),
      make(
        "assumption_recorded",
        { text: "Payloads fit in 256 KB.", eventIds: [third] },
        { offset: 1_000 },
      ),
      make(
        "assumption_retracted",
        { text: "Different text.", eventIds: [third] },
        { offset: 2_000 },
      ),
    ]);

    expect(byEventId.assumptions).toEqual([]);
  });
});

describe("contradictions", () => {
  it("flags, repairs by text or event id, and records unmatched repairs", () => {
    const first = uuid(201);
    const second = uuid(202);
    const flagX = make(
      "contradiction_flagged",
      { text: "Exactly-once delivery.", eventIds: [first] },
      { offset: 1_000 },
    );
    const flagY = make(
      "contradiction_flagged",
      { text: "No retries needed.", eventIds: [second] },
      { offset: 2_000 },
    );
    const repairX = make(
      "contradiction_repaired",
      { text: "Exactly-once delivery.", eventIds: [] },
      { offset: 3_000 },
    );
    const repairY = make(
      "contradiction_repaired",
      { text: "Something else.", eventIds: [second] },
      { offset: 4_000 },
    );
    const unmatched = make(
      "contradiction_repaired",
      { text: "Never flagged.", eventIds: [uuid(203)] },
      { offset: 5_000 },
    );
    const state = fold([started(), flagX, flagY, repairX, repairY, unmatched]);

    expect(state.contradictions).toHaveLength(3);
    expect(state.contradictions[0]).toMatchObject({
      text: "Exactly-once delivery.",
      repaired: true,
      flaggedEventId: flagX.eventId,
      repairedEventId: repairX.eventId,
    });
    expect(state.contradictions[1]).toMatchObject({
      text: "No retries needed.",
      repaired: true,
      repairedEventId: repairY.eventId,
    });
    expect(state.contradictions[2]).toMatchObject({
      text: "Never flagged.",
      repaired: true,
      flaggedEventId: unmatched.eventId,
      repairedEventId: unmatched.eventId,
    });
  });

  it("leaves a second repair of the same contradiction unmatched", () => {
    const state = fold([
      started(),
      make(
        "contradiction_flagged",
        { text: "Exactly-once.", eventIds: [uuid(211)] },
        { offset: 1_000 },
      ),
      make(
        "contradiction_repaired",
        { text: "Exactly-once.", eventIds: [] },
        { offset: 2_000 },
      ),
      make(
        "contradiction_repaired",
        { text: "Exactly-once.", eventIds: [] },
        { offset: 3_000 },
      ),
    ]);

    expect(state.contradictions).toHaveLength(2);
    expect(state.contradictions.every((c) => c.repaired)).toBe(true);
  });
});

describe("interviewer reveals, hints and phases", () => {
  it("de-duplicates revealed constraint ids across turns", () => {
    const state = fold([
      started(),
      turn({ decision: { revealConstraintIds: ["c1", "c2"] }, offset: 1_000 }),
      turn({ decision: { revealConstraintIds: ["c2", "c3"] }, offset: 2_000 }),
      turn({ decision: { revealConstraintIds: ["c3"] }, offset: 3_000 }),
    ]);

    expect(state.revealedConstraintIds).toEqual(["c1", "c2", "c3"]);
  });

  it("tracks the highest hint level per phase", () => {
    const last = make(
      "hint_given",
      { phase: "wrap_up", level: 4, text: "Last hint." },
      { offset: 6_000 },
    );
    const state = fold([
      started(),
      make(
        "hint_given",
        { phase: "requirements", level: 1, text: "First." },
        { offset: 1_000 },
      ),
      make(
        "hint_given",
        { phase: "requirements", level: 2, text: "Second." },
        { offset: 2_000 },
      ),
      make(
        "phase_changed",
        { from: "requirements", to: "estimation", reason: "decision" },
        { offset: 3_000 },
      ),
      make(
        "hint_given",
        { phase: "estimation", level: 1, text: "Third." },
        { offset: 4_000 },
      ),
      last,
    ]);

    expect(state.hintLevels).toEqual({
      requirements: 2,
      estimation: 1,
      wrap_up: 4,
    });
    expect(state.hintCount).toBe(4);
    expect(state.lastInterviewerAt).toBe(last.serverTime);
    expect(state.lastInterviewerSequence).toBe(last.sequence);
  });

  it("moves the phase and restarts its timer", () => {
    const change = make(
      "phase_changed",
      { from: "requirements", to: "high_level", reason: "time" },
      { offset: 90_000 },
    );
    const state = fold([
      started(),
      candidate("Start.", { offset: 1_000 }),
      change,
    ]);

    expect(state.phase).toBe("high_level");
    expect(state.phaseStartedAt).toBe(change.serverTime);
  });

  it("tracks the last interviewer and candidate contact", () => {
    const interviewer = turn({ offset: 3_000 });
    const candidateTurn = candidate("Let me think.", { offset: 2_000 });
    const state = fold([started(), candidateTurn, interviewer]);

    if (candidateTurn.type !== "candidate_turn")
      throw new Error("expected candidate");
    expect(state.lastCandidateAt).toBe(candidateTurn.payload.endedAt);
    expect(state.lastCandidateSequence).toBe(candidateTurn.sequence);
    expect(state.lastInterviewerAt).toBe(interviewer.serverTime);
    expect(state.lastInterviewerSequence).toBe(interviewer.sequence);
    expect(state.lastActivityAt).toBe(interviewer.serverTime);
  });

  it("records a silence check-in time only for check-in rationale", () => {
    const checkin = turn({
      decision: { rationaleCode: "silence_checkin" },
      offset: 65_000,
    });

    expect(fold([started(), checkin]).lastCheckinAt).toBe(checkin.serverTime);
    expect(fold([started(), turn({ offset: 1_000 })]).lastCheckinAt).toBeNull();
  });

  it("keeps the latest diagram revision", () => {
    const graph = {
      nodes: [{ id: "n1", label: "API" }],
      edges: [],
      unknowns: [],
    };
    const state = fold([
      started(),
      make(
        "diagram_revision",
        { clientSeq: 3, scene: [{ id: "n1" }], graph },
        { offset: 1_000 },
      ),
      make(
        "diagram_revision",
        {
          clientSeq: 7,
          scene: [{ id: "n1" }, { id: "n2" }],
          graph,
        },
        { offset: 2_000 },
      ),
    ]);

    expect(state.latestClientSeq).toBe(7);
    expect(state.latestScene).toEqual([{ id: "n1" }, { id: "n2" }]);
    expect(state.graph).toEqual(graph);
    expect(state.lastActivityAt).toBe(at(2_000));
  });
});

describe("status changes", () => {
  it("records the ended reason", () => {
    const state = fold([
      started(),
      make("ended", { reason: "budget" }, { offset: 1_000 }),
    ]);

    expect(state.status).toBe("ended");
    expect(state.endedReason).toBe("budget");
  });

  it("stores the assessment", () => {
    const created = assessment();

    const state = fold([
      started(),
      make("ended", { reason: "candidate" }, { offset: 1_000 }),
      make(
        "assessment_created",
        { assessment: created, usage: { costUsd: 0.1 } },
        { offset: 2_000 },
      ),
    ]);

    expect(state.assessment).toEqual(created);
  });

  it("resets to a fresh state when session_started repeats", () => {
    const afterCandidate = fold([
      started(),
      candidate("Start.", { offset: 5_000 }),
    ]);
    const restarted = applyEvent(afterCandidate, started({ offset: 9_000 }));

    expect(restarted).toMatchObject({
      status: "active",
      activeElapsedMs: 0,
      version: 3,
      lastCandidateAt: null,
    });
    expect(restarted.config).toEqual(config());
  });
});

describe("stateAt", () => {
  it("equals the fold of the prefix for every sequence", () => {
    const events = [
      started(),
      candidate("Start.", { offset: 1_000 }),
      turn({ offset: 2_000 }),
      make(
        "phase_changed",
        { from: "requirements", to: "estimation", reason: "decision" },
        { offset: 3_000 },
      ),
      make("paused", { reason: "candidate" }, { offset: 4_000 }),
    ];

    for (const event of events) {
      const prefix = events.filter((e) => e.sequence <= event.sequence);

      expect(stateAt(events, event.sequence)).toEqual(fold(prefix));
    }
    expect(stateAt(events, 1).version).toBe(1);
    expect(stateAt(events, 4).phase).toBe("estimation");
  });

  it("passes the live clock through", () => {
    const events = [started(), candidate("Start.", { offset: 1_000 })];
    const now = new Date(at(11_000));

    expect(stateAt(events, 2, now)).toEqual(fold(events, now));
    expect(stateAt(events, 2, now).activeElapsedMs).toBe(11_000);
  });
});

describe("helpers", () => {
  it("reports the last sequence", () => {
    expect(lastSequence([])).toBe(0);

    const events = [started(), candidate("Start.", { offset: 1_000 })];
    expect(lastSequence(events)).toBe(2);
  });

  it("narrows by event type", () => {
    const event = candidate("Start.", { offset: 1_000 });

    expect(hasType(event, "candidate_turn")).toBe(true);
    expect(hasType(event, "ended")).toBe(false);
    expect(payloadOf(event, "candidate_turn")).toEqual(event.payload);
    expect(payloadOf(event, "ended")).toBeNull();
  });
});
