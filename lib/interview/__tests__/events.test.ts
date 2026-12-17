import {
  CLIENT_EVENT_TYPES,
  CURRENT_EVENT_VERSION,
  SERVER_EVENT_TYPES,
  isClientEventType,
  parseLedgerLine,
  payloadSchemas,
  phaseIndex,
  serializeEvent,
  upcast,
} from "../events";
import type {
  Assessment,
  EventPayloadMap,
  EventType,
  SessionConfig,
  TurnDecision,
} from "../types";

const SESSION_ID = "0192f0a0-0000-4000-8000-000000000001";
const EVENT_ID = "0192f0a0-0000-4000-8000-000000000002";
const ISO = "2026-12-12T10:00:00.000Z";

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
      interviewerPrompt: { version: "1", hash: "hash-interviewer" },
      evaluatorPrompt: { version: "1", hash: "hash-evaluator" },
      rubric: { version: "rubric.v1", hash: "hash-rubric" },
      policy: { version: "policy.v1", hash: "hash-policy" },
    },
  };
}

function decision(overrides: Partial<TurnDecision> = {}): TurnDecision {
  return {
    action: "probe",
    utterance: "What happens when the worker dies?",
    revealConstraintIds: [],
    evidenceEventIds: [EVENT_ID],
    rationaleCode: "failure_mode",
    ...overrides,
  };
}

function assessment(): Assessment {
  return {
    dimensions: [],
    contradictions: [],
    summary: "Not enough evidence.",
    coveragePct: 0,
    overall: null,
    droppedCount: 0,
    rubricVersion: "rubric.v1",
    calibrated: false,
    model: "mock",
  };
}

function validPayloads(): { [K in EventType]: EventPayloadMap[K] } {
  return {
    session_started: config(),
    candidate_turn: {
      text: "Start with the requirements.",
      source: "text",
      startedAt: ISO,
      endedAt: ISO,
    },
    interviewer_turn: {
      decision: decision(),
      basedOnVersion: 1,
      usage: { costUsd: 0.01 },
    },
    decision_rejected: {
      reasons: ["praise"],
      raw: { action: "wait" },
      attempt: 1,
      usage: { costUsd: 0.01 },
    },
    diagram_revision: {
      clientSeq: 1,
      scene: [],
      graph: { nodes: [], edges: [], unknowns: [] },
    },
    assumption_recorded: {
      text: "At-least-once delivery.",
      eventIds: [EVENT_ID],
    },
    assumption_retracted: {
      text: "At-least-once delivery.",
      eventIds: [EVENT_ID],
    },
    contradiction_flagged: { text: "Exactly-once.", eventIds: [EVENT_ID] },
    contradiction_repaired: { text: "Exactly-once.", eventIds: [EVENT_ID] },
    phase_changed: {
      from: "requirements",
      to: "estimation",
      reason: "decision",
    },
    paused: { reason: "candidate" },
    resumed: {},
    provider_event: { kind: "latency", detail: { stage: "decision" } },
    ended: { reason: "candidate" },
    assessment_created: { assessment: assessment(), usage: { costUsd: 0.05 } },
    hint_given: {
      phase: "requirements",
      level: 1,
      text: "What does the receiver do first?",
    },
  };
}

function envelope(
  type: string,
  payload: unknown,
  overrides: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    v: CURRENT_EVENT_VERSION,
    eventId: EVENT_ID,
    sessionId: SESSION_ID,
    sequence: 2,
    serverTime: ISO,
    type,
    payload,
    ...overrides,
  });
}

describe("payload schemas", () => {
  const payloads = validPayloads();

  it.each(Object.keys(payloads) as EventType[])(
    "parses a valid %s payload and its ledger line",
    (type) => {
      const payload = payloads[type];

      expect(payloadSchemas[type].parse(payload)).toEqual(payload);

      const { event, upcastFrom } = parseLedgerLine(envelope(type, payload));
      expect(event.type).toBe(type);
      expect(event.payload).toEqual(payload);
      expect(upcastFrom).toBeNull();
    },
  );

  it("still decodes a stored candidate pause carrying effectiveAt", () => {
    const line = envelope("paused", {
      reason: "candidate",
      effectiveAt: ISO,
    });
    const { event } = parseLedgerLine(line);
    expect(event.type).toBe("paused");
    expect(event.payload).toEqual({ reason: "candidate", effectiveAt: ISO });
  });

  it("names the field of an invalid candidate turn", () => {
    const line = envelope("candidate_turn", {
      text: 7,
      source: "text",
      startedAt: ISO,
      endedAt: ISO,
    });

    expect(() => parseLedgerLine(line)).toThrow(
      /invalid candidate_turn payload at text/,
    );
  });

  it("rejects unknown keys in a strict payload", () => {
    const payload = { ...payloads.candidate_turn, extra: true };

    expect(() => payloadSchemas.candidate_turn.parse(payload)).toThrow();
  });

  it.each([
    [
      "a wait with an utterance",
      { action: "wait", utterance: "Hello?", evidenceEventIds: [] },
      "wait requires an empty utterance",
    ],
    [
      "a non-wait with an empty utterance",
      { action: "probe", utterance: "   ", evidenceEventIds: [EVENT_ID] },
      "utterance is required",
    ],
    [
      "a transition without a phase",
      {
        action: "transition",
        utterance: "Moving on.",
        evidenceEventIds: [EVENT_ID],
      },
      "phase is required for transition",
    ],
    [
      "a non-transition with a phase",
      {
        action: "probe",
        utterance: "Moving on.",
        phase: "estimation",
        evidenceEventIds: [EVENT_ID],
      },
      "phase is only allowed for transition",
    ],
    [
      "a non-wait with no evidence",
      { action: "probe", utterance: "Moving on.", evidenceEventIds: [] },
      "evidenceEventIds is required",
    ],
  ] as const)("rejects %s", (_name, overrides, message) => {
    const payload = {
      decision: { ...decision(), revealConstraintIds: [], ...overrides },
      basedOnVersion: 0,
      usage: { costUsd: 0 },
    };

    expect(() => payloadSchemas.interviewer_turn.parse(payload)).toThrow(
      message,
    );
  });
});

describe("parseLedgerLine envelope", () => {
  it("rejects a line that is not an object", () => {
    expect(() => parseLedgerLine("null")).toThrow("line is not an object");
    expect(() => parseLedgerLine("42")).toThrow("line is not an object");
  });

  it("rejects an unknown event type", () => {
    expect(() => parseLedgerLine(envelope("invented", {}))).toThrow(
      'unknown event type "invented"',
    );
  });

  it.each([
    ["v", { v: undefined }],
    ["eventId", { eventId: undefined }],
    ["sessionId", { sessionId: undefined }],
    ["sequence", { sequence: undefined }],
    ["serverTime", { serverTime: undefined }],
  ] as const)("rejects a line with no %s", (_field, overrides) => {
    expect(() => parseLedgerLine(envelope("resumed", {}, overrides))).toThrow(
      "invalid event envelope",
    );
  });

  it("rejects a bad timestamp field through the payload schema", () => {
    const line = envelope("candidate_turn", {
      ...validPayloads().candidate_turn,
      startedAt: "yesterday",
    });

    expect(() => parseLedgerLine(line)).toThrow(
      /invalid candidate_turn payload at startedAt/,
    );
  });

  it("round-trips a serialized event", () => {
    const { event } = parseLedgerLine(
      envelope("candidate_turn", validPayloads().candidate_turn),
    );

    expect(parseLedgerLine(serializeEvent(event)).event).toEqual(event);
  });
});

describe("upcast", () => {
  it("upcasts an interviewer turn from v0 to v1 in memory only", () => {
    const payload = {
      decision: decision(),
      usage: { costUsd: 0.02 },
    };
    const before = JSON.parse(JSON.stringify(payload)) as unknown;
    const line = JSON.stringify({
      v: 0,
      eventId: EVENT_ID,
      sessionId: SESSION_ID,
      sequence: 2,
      serverTime: ISO,
      type: "interviewer_turn",
      payload,
    });

    const { event, upcastFrom } = parseLedgerLine(line);

    expect(upcastFrom).toBe(0);
    expect(event.v).toBe(CURRENT_EVENT_VERSION);
    expect(event.payload).toEqual({
      decision: decision(),
      basedOnVersion: 0,
      usage: { costUsd: 0.02 },
    });
    expect(payload).toEqual(before);
    expect(payload).not.toHaveProperty("basedOnVersion");
    expect(line).toContain('"v":0');
  });

  it("leaves a current payload untouched", () => {
    const payload = { kind: "latency", detail: {} };

    const result = upcast("provider_event", CURRENT_EVENT_VERSION, payload);

    expect(result.payload).toBe(payload);
    expect(result.version).toBe(CURRENT_EVENT_VERSION);
  });

  it("has no cast for an older version of another type", () => {
    const payload = { text: "hello" };

    const result = upcast("assumption_recorded", 0, payload);

    expect(result.version).toBe(0);
    expect(result.payload).toBe(payload);
  });
});

describe("event type partitions", () => {
  it("lists the client and server types disjointly and completely", () => {
    const client = new Set<string>(CLIENT_EVENT_TYPES);
    const server = new Set<string>(SERVER_EVENT_TYPES);
    const all = Object.keys(payloadSchemas);

    for (const type of client) expect(server.has(type)).toBe(false);
    expect([...client, ...server].sort()).toEqual([...all].sort());
  });

  it("recognizes client event types", () => {
    expect(isClientEventType("candidate_turn")).toBe(true);
    expect(isClientEventType("interviewer_turn")).toBe(false);
  });

  it("indexes phases", () => {
    expect(phaseIndex("requirements")).toBe(0);
    expect(phaseIndex("wrap_up")).toBe(5);
  });
});
