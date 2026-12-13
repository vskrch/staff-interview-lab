import { loadContent } from "../content";
import { fold } from "../fold";
import {
  budgetsFor,
  closingDecision,
  decideGate,
  endReady,
  forcedWrapUp,
  gateContext,
  openingDecision,
  remainingMs,
} from "../turn";
import type { Phase, SessionEvent, SessionState } from "../types";

const content = loadContent();
const policy = content.policy;
const card = content.cardsById.get("webhook-delivery")!;

const config = {
  sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  cardId: card.id,
  cardVersion: card.version,
  level: "senior" as const,
  mode: "interview" as const,
  input: "text" as const,
  durationMin: 45,
  content: content.refs,
};

const started: SessionEvent = {
  v: 1,
  eventId: "11111111-1111-4111-8111-111111111111",
  sessionId: config.sessionId,
  sequence: 1,
  serverTime: "2026-12-12T00:00:00.000Z",
  type: "session_started",
  payload: config,
};

function at(minutes: number): Date {
  return new Date(Date.parse("2026-12-12T00:00:00.000Z") + minutes * 60_000);
}

function stateAt(
  minutes: number,
  overrides: Partial<SessionState> = {},
): SessionState {
  const state = fold([started]);
  return {
    ...state,
    activeElapsedMs: minutes * 60_000,
    lastEventAt: at(minutes).toISOString(),
    ...overrides,
  };
}

describe("budgets", () => {
  it("scales the 45-minute budgets for 30 minutes", () => {
    const state = stateAt(0, { config: { ...config, durationMin: 30 } });
    const budgets = budgetsFor(state, policy);
    expect(budgets.requirements).toBeCloseTo((8 * 30 * 60_000) / 45, 5);
    expect(Object.values(budgets).reduce((a, b) => a + b, 0)).toBeCloseTo(
      30 * 60_000,
      5,
    );
  });

  it("reserves drill.wrapUpMin and zeroes other phases in a drill", () => {
    const state = stateAt(0, {
      config: {
        ...config,
        mode: "drill",
        focus: "sizing",
        durationMin: 10,
      },
    });
    const budgets = budgetsFor(state, policy);
    expect(budgets.estimation).toBe(9 * 60_000);
    expect(budgets.wrap_up).toBe(60_000);
    expect(budgets.deep_dive).toBe(0);
  });
});

describe("remaining time and forced wrap-up", () => {
  it("is 45 minutes at the start and 0 after 45 minutes of active time", () => {
    expect(remainingMs(stateAt(0), policy, at(0))).toBe(45 * 60_000);
    expect(remainingMs(stateAt(45), policy, at(45))).toBe(0);
  });

  it("excludes paused time", () => {
    const state = stateAt(10, {
      status: "paused",
      activeElapsedMs: 5 * 60_000,
    });
    expect(remainingMs(state, policy, at(30))).toBe(40 * 60_000);
  });

  it("forces wrap_up when the remaining time equals its budget", () => {
    expect(forcedWrapUp(stateAt(41.9), policy, at(41.9))).toBeNull();
    expect(forcedWrapUp(stateAt(42), policy, at(42))).toBe("wrap_up");
    expect(
      forcedWrapUp(stateAt(44, { phase: "wrap_up" }), policy, at(44)),
    ).toBeNull();
  });
});

describe("end", () => {
  it("is not ready while time remains", () => {
    expect(endReady(stateAt(44), policy, at(44), false)).toBe(false);
  });

  it("is ready at time when the candidate is silent", () => {
    expect(endReady(stateAt(45), policy, at(45), false)).toBe(true);
  });

  it("waits for endGraceS while the candidate is still speaking", () => {
    expect(endReady(stateAt(45), policy, at(45), true)).toBe(false);
    const grace = policy.endGraceS;
    expect(endReady(stateAt(45), policy, at(45 + grace / 60), true)).toBe(true);
  });
});

describe("gate context", () => {
  const flags = {
    candidateSpeaking: false,
    interviewerSpeaking: false,
    explicitRequest: false,
    decisionInFlight: false,
  };

  it("holds while a decision is in flight", () => {
    const state = stateAt(1);
    expect(
      decideGate(state, policy, at(1), { ...flags, decisionInFlight: true }),
    ).toBe("hold");
  });

  it("opens after a candidate turn once the debounce has passed", () => {
    const state = stateAt(1, {
      lastCandidateSequence: 2,
      lastCandidateAt: at(1).toISOString(),
      lastInterviewerAt: at(1).toISOString(),
      lastActivityAt: at(1).toISOString(),
    });
    expect(
      decideGate(state, policy, at(1 + (policy.debounceS + 0.1) / 60), flags),
    ).toBe("turn");
    expect(
      decideGate(state, policy, at(1 + (policy.debounceS - 0.5) / 60), flags),
    ).toBe("hold");
  });

  it("check-ins after silence, respecting the cooldown", () => {
    const state = stateAt(1);
    const quiet = 1 + policy.silenceCheckinS / 60;
    expect(decideGate(state, policy, at(quiet), flags)).toBe("checkin");
    const checked = { ...state, lastCheckinAt: at(quiet).toISOString() };
    expect(
      decideGate(
        checked,
        policy,
        at(quiet + policy.checkinCooldownS / 60 - 1),
        flags,
      ),
    ).toBe("hold");
  });

  it("holds when the session is paused or ended", () => {
    expect(
      decideGate(stateAt(1, { status: "paused" }), policy, at(1), flags),
    ).toBe("hold");
    expect(
      decideGate(stateAt(1, { status: "ended" }), policy, at(1), flags),
    ).toBe("hold");
  });

  it("reports the remaining seconds", () => {
    const context = gateContext(stateAt(15), policy, at(15), flags);
    expect(context.remainingS).toBe(30 * 60);
  });
});

describe("opening and closing", () => {
  it("opening is the card prompt plus the policy suffix", () => {
    const decision = openingDecision({
      prompt: card.prompt,
      policy,
      sessionStartedEventId: started.eventId,
    });
    expect(decision.utterance).toBe(
      `${card.prompt}\n\n${policy.openingSuffix}`,
    );
    expect(decision.evidenceEventIds).toEqual([started.eventId]);
    expect(decision.action).toBe("answer");
  });

  it("drill opening uses the focus opening", () => {
    const decision = openingDecision({
      prompt: card.prompt,
      policy,
      sessionStartedEventId: started.eventId,
      focus: "reliability",
    });
    expect(decision.utterance).toBe(
      `${card.prompt}\n\n${String(policy.drill.openings.reliability)}`,
    );
  });

  it("closing cites the last candidate turn, or the start when there is none", () => {
    expect(closingDecision([started], policy).evidenceEventIds).toEqual([
      started.eventId,
    ]);
    const candidate = {
      ...started,
      eventId: "22222222-2222-4222-8222-222222222222",
      sequence: 2,
      type: "candidate_turn" as const,
      payload: {
        text: "I would start with the API.",
        source: "text" as const,
        startedAt: "2026-12-12T00:00:05.000Z",
        endedAt: "2026-12-12T00:00:06.000Z",
      },
    };
    expect(
      closingDecision([started, candidate], policy).evidenceEventIds,
    ).toEqual([candidate.eventId]);
    expect(closingDecision([started], policy).utterance).toBe(
      policy.closingLine,
    );
  });
});

describe("phase types", () => {
  it("covers every phase", () => {
    const budgets = budgetsFor(stateAt(0), policy);
    const phases: Phase[] = [
      "requirements",
      "estimation",
      "api_data",
      "high_level",
      "deep_dive",
      "wrap_up",
    ];
    for (const phase of phases) expect(budgets[phase]).toBeGreaterThan(0);
  });
});
