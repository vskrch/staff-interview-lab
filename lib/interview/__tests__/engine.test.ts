import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadContent } from "../content";
import { createEngine, Engine, transcriptOf } from "../engine";
import { FakeClock, LedgerError, LedgerStore } from "../store";
import { openingDecision } from "../turn";
import { assessSession } from "../assessment";
import { createMockEvaluator } from "@/lib/providers/mock-evaluator";
import type { SessionEvent, TextModel } from "../types";
import { createMockTextModel } from "@/lib/providers/text";

const content = loadContent();
const card = content.cardsById.get("webhook-delivery")!;
const CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

let uuidCounter = 0;
function nextUuid(): string {
  uuidCounter += 1;
  const suffix = String(uuidCounter).padStart(12, "0");
  return `22222222-2222-4222-8222-${suffix}`;
}

interface Harness {
  dir: string;
  clock: FakeClock;
  store: LedgerStore;
  brain: ReturnType<typeof createMockTextModel>;
  engine: Engine;
  sessionId: string;
  cleanup: () => void;
}

function setup(
  script: readonly unknown[] = [],
  options: {
    durationMin?: number;
    mode?: "interview" | "drill";
    focus?: "sizing";
    brain?: TextModel;
    budget?: { sessionBudgetUsd: number; reserveUsd: number };
  } = {},
): Harness {
  const dir = mkdtempSync(join(tmpdir(), "engine-test-"));
  const clock = new FakeClock("2026-12-12T09:00:00.000Z");
  const store = new LedgerStore({
    dir,
    clock,
    leaseS: 10,
    // The harness ticks the clock far faster than a live client; recovery is
    // covered by store.test.ts, so it is effectively off here.
    recoveryPauseS: 1e9,
  });
  const brain = createMockTextModel(script);
  const engine = new Engine({
    content,
    store,
    brain: options.brain ?? brain,
    now: () => clock.now(),
    budget: options.budget,
  });
  const sessionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  return {
    dir,
    clock,
    store,
    brain,
    engine,
    sessionId,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function createSession(
  harness: Harness,
  options: {
    durationMin?: number;
    mode?: "interview" | "drill";
    focus?: "sizing";
  } = {},
): Promise<void> {
  const startedEventId = "11111111-1111-4111-8111-111111111111";
  const config = {
    sessionId: harness.sessionId,
    cardId: card.id,
    cardVersion: card.version,
    level: "senior" as const,
    mode: options.mode ?? ("interview" as const),
    ...(options.focus ? { focus: options.focus } : {}),
    input: "text" as const,
    durationMin: options.durationMin ?? 45,
    content: content.refs,
  };
  await harness.store.create(
    config,
    openingDecision({
      prompt: card.prompt,
      policy: content.policy,
      sessionStartedEventId: startedEventId,
      focus: options.focus,
    }),
    { startedEventId },
  );
}

async function candidate(h: Harness, text: string): Promise<SessionEvent> {
  return h.store.append(h.sessionId, {
    type: "candidate_turn",
    payload: {
      text,
      source: "text",
      startedAt: h.clock.now().toISOString(),
      endedAt: h.clock.now().toISOString(),
    },
    origin: "client",
    eventId: nextUuid(),
  });
}

function probeDecision(evidence: string[]) {
  return {
    action: "probe",
    utterance: "What happens when a worker crashes mid-attempt?",
    revealConstraintIds: [],
    evidenceEventIds: evidence,
    rationaleCode: "failure_mode",
  };
}

function usageEvents(events: SessionEvent[]) {
  return events.flatMap((event) =>
    event.type === "provider_event" &&
    (event.payload as { kind?: string }).kind === "usage"
      ? [
          event.payload as {
            detail?: { stage?: string };
            usage?: { costUsd?: number };
          },
        ]
      : [],
  );
}

describe("opening", () => {
  it("appends session_started then the deterministic opening with no model call", async () => {
    const h = setup();
    try {
      await createSession(h);
      const events = h.store.events(h.sessionId);
      expect(events.map((e) => e.type)).toEqual([
        "session_started",
        "interviewer_turn",
      ]);
      const opening = events[1]!;
      if (opening.type !== "interviewer_turn") throw new Error("expected turn");
      expect(opening.payload.decision.utterance).toContain(
        content.policy.openingSuffix,
      );
      expect(opening.payload.usage.costUsd).toBe(0);
      expect(h.brain.calls).toHaveLength(0);
    } finally {
      h.cleanup();
    }
  });
});

describe("turn loop", () => {
  it("answers a candidate turn after the debounce and appends the decision", async () => {
    const h = setup([]);
    try {
      await createSession(h);
      const turn = await candidate(h, "I would start with the outbox table.");
      h.clock.advance(3000);
      const scripted = createMockTextModel([probeDecision([turn.eventId])]);
      const engine = new Engine({
        content,
        store: h.store,
        brain: scripted,
        now: () => h.clock.now(),
      });
      const result = await engine.turn(h.sessionId, CLIENT, {});
      expect(result.gate).toBe("turn");
      expect(result.interviewerTurn?.type).toBe("interviewer_turn");
      expect(scripted.calls).toHaveLength(1);
      const last = h.store.events(h.sessionId).at(-1)!;
      expect(last.type).toBe("interviewer_turn");
    } finally {
      h.cleanup();
    }
  });

  it("holds before the debounce and while a candidate is speaking", async () => {
    const h = setup();
    try {
      await createSession(h);
      await candidate(h, "Let me think about the API.");
      const early = await h.engine.turn(h.sessionId, CLIENT, {});
      expect(early.gate).toBe("hold");
      h.clock.advance(3000);
      const speaking = await h.engine.turn(h.sessionId, CLIENT, {
        candidateSpeaking: true,
      });
      expect(speaking.gate).toBe("hold");
    } finally {
      h.cleanup();
    }
  });

  it("retries once and appends exactly 2 rejections when both fail", async () => {
    const h = setup();
    try {
      await createSession(h);
      const turn = await candidate(h, "The API is a single POST.");
      const bad = {
        action: "probe",
        utterance: "Well done. You should use an idempotency key.",
        revealConstraintIds: [],
        evidenceEventIds: [turn.eventId],
        rationaleCode: "overclaim",
      };
      const scripted = createMockTextModel([bad, bad]);
      const engine = new Engine({
        content,
        store: h.store,
        brain: scripted,
        now: () => h.clock.now(),
      });
      h.clock.advance(3000);
      const result = await engine.turn(h.sessionId, CLIENT, {});
      expect(result.interviewerTurn).toBeNull();
      expect(scripted.calls).toHaveLength(2);
      const rejected = h.store
        .events(h.sessionId)
        .filter((e) => e.type === "decision_rejected");
      expect(rejected).toHaveLength(2);
      expect(h.store.state(h.sessionId).lastInterviewerSequence).toBe(2);
    } finally {
      h.cleanup();
    }
  });

  it("accepts a corrected retry after one rejection", async () => {
    const h = setup();
    try {
      await createSession(h);
      const turn = await candidate(h, "The API is a single POST.");
      const bad = {
        action: "probe",
        utterance: "Well done, that's right.",
        revealConstraintIds: [],
        evidenceEventIds: [turn.eventId],
        rationaleCode: "overclaim",
      };
      const good = probeDecision([turn.eventId]);
      const scripted = createMockTextModel([bad, good]);
      const engine = new Engine({
        content,
        store: h.store,
        brain: scripted,
        now: () => h.clock.now(),
      });
      h.clock.advance(3000);
      const result = await engine.turn(h.sessionId, CLIENT, {});
      expect(result.interviewerTurn).not.toBeNull();
      const rejected = h.store
        .events(h.sessionId)
        .filter((e) => e.type === "decision_rejected");
      expect(rejected).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  it("records a provider error when the brain throws, and keeps the session active", async () => {
    const failing: TextModel = {
      name: "failing",
      generateObject: () => Promise.reject(new Error("boom")),
    };
    const h = setup([], { brain: failing });
    try {
      await createSession(h);
      await candidate(h, "I would shard by tenant.");
      h.clock.advance(3000);
      const result = await h.engine.turn(h.sessionId, CLIENT, {});
      expect(result.interviewerTurn).toBeNull();
      const events = h.store.events(h.sessionId);
      expect(events.some((e) => e.type === "provider_event")).toBe(true);
      expect(h.store.state(h.sessionId).status).toBe("active");
    } finally {
      h.cleanup();
    }
  });

  it("counts a brain call that hangs past brainTimeoutS as a failed attempt", async () => {
    jest.useFakeTimers();
    const hanging: TextModel = {
      name: "hanging",
      generateObject: () => new Promise(() => undefined),
    };
    const h = setup([], { brain: hanging });
    try {
      await createSession(h);
      await candidate(h, "I would keep the queue in the same database.");
      h.clock.advance(3000);
      const pending = h.engine.turn(h.sessionId, CLIENT, {});
      await jest.advanceTimersByTimeAsync(
        content.policy.brainTimeoutS * 1000 + 10,
      );
      const result = await pending;
      expect(result.interviewerTurn).toBeNull();
      const errors = h.store
        .events(h.sessionId)
        .filter((e) => e.type === "provider_event");
      expect(errors).toHaveLength(1);
      expect(errors[0]?.payload).toMatchObject({
        kind: "error",
        detail: { stage: "decision" },
      });
    } finally {
      jest.useRealTimers();
      h.cleanup();
    }
  });

  it("makes exactly one brain call for two concurrent turns", async () => {
    let calls = 0;
    const slow: TextModel = {
      name: "slow",
      generateObject: async ({ messages }) => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        const text = messages.map((m) => m.content).join("\n");
        const id = /\[([0-9a-f-]{36})\] candidate:/.exec(text)?.[1] ?? "";
        return { object: probeDecision([id]), usage: { costUsd: 0 } };
      },
    };
    const h = setup([], { brain: slow });
    try {
      await createSession(h);
      await candidate(h, "I would use a queue between services.");
      h.clock.advance(3000);
      const [a, b] = await Promise.all([
        h.engine.turn(h.sessionId, CLIENT, {}),
        h.engine.turn(h.sessionId, CLIENT, {}),
      ]);
      expect(calls).toBe(1);
      expect([a.gate, b.gate].filter((g) => g === "turn")).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  it("discards a decision that a newer candidate turn made stale", async () => {
    const holder: { current?: Harness } = {};
    const racing: TextModel = {
      name: "racing",
      generateObject: async ({ messages }) => {
        const harness = holder.current;
        if (!harness) throw new Error("harness not ready");
        const text = messages.map((m) => m.content).join("\n");
        const id = /\[([0-9a-f-]{36})\] candidate:/.exec(text)?.[1] ?? "";
        await candidate(harness, "One more thing: the receiver dedupes.");
        return { object: probeDecision([id]), usage: { costUsd: 0 } };
      },
    };
    const h = setup([], { brain: racing });
    holder.current = h;
    try {
      await createSession(h);
      await candidate(h, "I would start with the outbox.");
      h.clock.advance(3000);
      const result = await h.engine.turn(h.sessionId, CLIENT, {});
      expect(result.stale).toBe(true);
      expect(result.interviewerTurn).toBeNull();
      const turns = h.store
        .events(h.sessionId)
        .filter((e) => e.type === "interviewer_turn");
      expect(turns).toHaveLength(1); // only the opening
      expect(usageEvents(h.store.events(h.sessionId))).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  it("rethrows an unexpected append error instead of holding", async () => {
    const h = setup();
    try {
      await createSession(h);
      const turn = await candidate(h, "I would start with the outbox.");
      h.clock.advance(3000);
      const scripted = createMockTextModel([
        probeDecision([turn.eventId]),
        probeDecision([turn.eventId]),
      ]);
      const engine = new Engine({
        content,
        store: h.store,
        brain: scripted,
        now: () => h.clock.now(),
      });
      const appendAll = jest.spyOn(h.store, "appendAll");
      appendAll.mockRejectedValueOnce(new Error("disk full"));
      await expect(engine.turn(h.sessionId, CLIENT, {})).rejects.toThrow(
        "disk full",
      );
      appendAll.mockRejectedValueOnce(
        new LedgerError(500, "storage_error", "io failed"),
      );
      await expect(engine.turn(h.sessionId, CLIENT, {})).rejects.toThrow(
        "io failed",
      );
    } finally {
      h.cleanup();
    }
  });

  it("does not make a decision stale for a diagram revision", async () => {
    const holder: { current?: Harness } = {};
    const drawing: TextModel = {
      name: "drawing",
      generateObject: async ({ messages }) => {
        const harness = holder.current;
        if (!harness) throw new Error("harness not ready");
        const text = messages.map((m) => m.content).join("\n");
        const id = /\[([0-9a-f-]{36})\] candidate:/.exec(text)?.[1] ?? "";
        await harness.store.append(harness.sessionId, {
          type: "diagram_revision",
          payload: {
            clientSeq: 1,
            scene: [],
            graph: { nodes: [], edges: [], unknowns: [] },
          },
          origin: "client",
          eventId: nextUuid(),
        });
        return { object: probeDecision([id]), usage: { costUsd: 0 } };
      },
    };
    const h = setup([], { brain: drawing });
    holder.current = h;
    try {
      await createSession(h);
      await candidate(h, "The workers pull from a queue.");
      h.clock.advance(3000);
      const result = await h.engine.turn(h.sessionId, CLIENT, {});
      expect(result.stale ?? false).toBe(false);
      expect(result.interviewerTurn).not.toBeNull();
    } finally {
      h.cleanup();
    }
  });
  it("discards a decision when the candidate pauses during the brain call", async () => {
    const holder: { current?: Harness } = {};
    const pausing: TextModel = {
      name: "pausing",
      generateObject: async ({ messages }) => {
        const harness = holder.current;
        if (!harness) throw new Error("harness not ready");
        const text = messages.map((m) => m.content).join("\n");
        const id = /\[([0-9a-f-]{36})\] candidate:/.exec(text)?.[1] ?? "";
        await harness.store.append(harness.sessionId, {
          type: "paused",
          payload: { reason: "candidate" },
          origin: "client",
          eventId: nextUuid(),
        });
        return { object: probeDecision([id]), usage: { costUsd: 0 } };
      },
    };
    const h = setup([], { brain: pausing });
    holder.current = h;
    try {
      await createSession(h);
      await candidate(h, "I would start with the outbox.");
      h.clock.advance(3000);
      const result = await h.engine.turn(h.sessionId, CLIENT, {});
      expect(result.gate).toBe("hold");
      expect(result.interviewerTurn).toBeNull();
      expect(result.ended).toBe(false);
      const turns = h.store
        .events(h.sessionId)
        .filter((e) => e.type === "interviewer_turn");
      expect(turns).toHaveLength(1); // only the opening
      const usage = usageEvents(h.store.events(h.sessionId));
      expect(usage).toHaveLength(1);
      expect(usage[0]?.detail?.stage).toBe("decision");
    } finally {
      h.cleanup();
    }
  });

  it("discards a decision when the session ends during the brain call", async () => {
    const holder: { current?: Harness } = {};
    const ending: TextModel = {
      name: "ending",
      generateObject: async ({ messages }) => {
        const harness = holder.current;
        if (!harness) throw new Error("harness not ready");
        const text = messages.map((m) => m.content).join("\n");
        const id = /\[([0-9a-f-]{36})\] candidate:/.exec(text)?.[1] ?? "";
        await harness.store.append(harness.sessionId, {
          type: "ended",
          payload: { reason: "candidate" },
          origin: "client",
          eventId: nextUuid(),
        });
        return { object: probeDecision([id]), usage: { costUsd: 0 } };
      },
    };
    const h = setup([], { brain: ending });
    holder.current = h;
    try {
      await createSession(h);
      await candidate(h, "I would start with the outbox.");
      h.clock.advance(3000);
      const result = await h.engine.turn(h.sessionId, CLIENT, {});
      expect(result.ended).toBe(true);
      expect(result.interviewerTurn).toBeNull();
      const turns = h.store
        .events(h.sessionId)
        .filter((e) => e.type === "interviewer_turn");
      expect(turns).toHaveLength(1); // only the opening
      expect(usageEvents(h.store.events(h.sessionId))).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  it("discards a decision when the candidate pauses and resumes during the brain call", async () => {
    const holder: { current?: Harness } = {};
    const pausing: TextModel = {
      name: "pause-resume",
      generateObject: async ({ messages }) => {
        const harness = holder.current;
        if (!harness) throw new Error("harness not ready");
        const text = messages.map((m) => m.content).join("\n");
        const id = /\[([0-9a-f-]{36})\] candidate:/.exec(text)?.[1] ?? "";
        await harness.store.append(harness.sessionId, {
          type: "paused",
          payload: { reason: "candidate" },
          origin: "client",
          eventId: nextUuid(),
        });
        await harness.store.append(harness.sessionId, {
          type: "resumed",
          payload: {},
          origin: "client",
          eventId: nextUuid(),
        });
        return { object: probeDecision([id]), usage: { costUsd: 0 } };
      },
    };
    const h = setup([], { brain: pausing });
    holder.current = h;
    try {
      await createSession(h);
      await candidate(h, "I would start with the outbox.");
      h.clock.advance(3000);
      const result = await h.engine.turn(h.sessionId, CLIENT, {});
      expect(result.stale).toBe(true);
      expect(result.interviewerTurn).toBeNull();
      expect(
        h.store
          .events(h.sessionId)
          .filter((event) => event.type === "interviewer_turn"),
      ).toHaveLength(1); // only the opening
      expect(usageEvents(h.store.events(h.sessionId))).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  it("discards an invalid response after pause and resume without retrying", async () => {
    const holder: { current?: Harness } = {};
    let calls = 0;
    const pausing: TextModel = {
      name: "pause-resume-invalid",
      generateObject: async ({ messages }) => {
        calls += 1;
        const harness = holder.current;
        if (!harness) throw new Error("harness not ready");
        const text = messages.map((m) => m.content).join("\n");
        const id = /\[([0-9a-f-]{36})\] candidate:/.exec(text)?.[1] ?? "";
        await harness.store.append(harness.sessionId, {
          type: "paused",
          payload: { reason: "candidate" },
          origin: "client",
          eventId: nextUuid(),
        });
        await harness.store.append(harness.sessionId, {
          type: "resumed",
          payload: {},
          origin: "client",
          eventId: nextUuid(),
        });
        return {
          object: {
            action: "probe",
            utterance: "Well done, that's right.",
            revealConstraintIds: [],
            evidenceEventIds: [id],
            rationaleCode: "overclaim",
          },
          usage: { costUsd: 0 },
        };
      },
    };
    const h = setup([], { brain: pausing });
    holder.current = h;
    try {
      await createSession(h);
      await candidate(h, "I would start with the outbox.");
      h.clock.advance(3000);
      const result = await h.engine.turn(h.sessionId, CLIENT, {});
      expect(result.stale).toBe(true);
      expect(result.interviewerTurn).toBeNull();
      expect(calls).toBe(1);
      expect(
        h.store
          .events(h.sessionId)
          .filter((event) => event.type === "decision_rejected"),
      ).toHaveLength(0);
      expect(usageEvents(h.store.events(h.sessionId))).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  it("does not store a rejection after the session ends mid-call", async () => {
    const holder: { current?: Harness } = {};
    const ending: TextModel = {
      name: "ending-invalid",
      generateObject: async ({ messages }) => {
        const harness = holder.current;
        if (!harness) throw new Error("harness not ready");
        const text = messages.map((m) => m.content).join("\n");
        const id = /\[([0-9a-f-]{36})\] candidate:/.exec(text)?.[1] ?? "";
        await harness.store.append(harness.sessionId, {
          type: "ended",
          payload: { reason: "candidate" },
          origin: "client",
          eventId: nextUuid(),
        });
        return {
          object: {
            action: "probe",
            utterance: "Well done, that's right.",
            revealConstraintIds: [],
            evidenceEventIds: [id],
            rationaleCode: "overclaim",
          },
          usage: { costUsd: 0 },
        };
      },
    };
    const h = setup([], { brain: ending });
    holder.current = h;
    try {
      await createSession(h);
      await candidate(h, "I would start with the outbox.");
      h.clock.advance(3000);
      const result = await h.engine.turn(h.sessionId, CLIENT, {});
      expect(result.ended).toBe(true);
      const rejected = h.store
        .events(h.sessionId)
        .filter((e) => e.type === "decision_rejected");
      expect(rejected).toHaveLength(0);
    } finally {
      h.cleanup();
    }
  });
});

describe("decision side effects", () => {
  it("appends phase_changed before the transition turn", async () => {
    const h = setup();
    try {
      await createSession(h);
      const turn = await candidate(h, "Here is my high-level design.");
      const transition = {
        action: "transition",
        utterance: "Let us move on. Which numbers matter most here?",
        revealConstraintIds: [],
        evidenceEventIds: [turn.eventId],
        rationaleCode: "time_management",
        phase: "estimation",
      };
      const scripted = createMockTextModel([transition]);
      const engine = new Engine({
        content,
        store: h.store,
        brain: scripted,
        now: () => h.clock.now(),
      });
      h.clock.advance(3000);
      const result = await engine.turn(h.sessionId, CLIENT, {});
      expect(result.interviewerTurn).not.toBeNull();
      const tail = h.store
        .events(h.sessionId)
        .slice(-2)
        .map((e) => e.type);
      expect(tail).toEqual(["phase_changed", "interviewer_turn"]);
      expect(h.store.state(h.sessionId).phase).toBe("estimation");
    } finally {
      h.cleanup();
    }
  });

  it("appends every ledger op as its own event", async () => {
    const h = setup();
    try {
      await createSession(h);
      const turn = await candidate(h, "I assume the receiver retries twice.");
      const decision = {
        ...probeDecision([turn.eventId]),
        ledger: [
          {
            op: "assume",
            text: "the receiver retries twice",
            eventIds: [turn.eventId],
          },
          {
            op: "contradiction",
            text: "twice versus once",
            eventIds: [turn.eventId],
          },
          {
            op: "repair",
            text: "twice, then dead-letter",
            eventIds: [turn.eventId],
          },
          {
            op: "retract",
            text: "the receiver retries twice",
            eventIds: [turn.eventId],
          },
        ],
      };
      const scripted = createMockTextModel([decision]);
      const engine = new Engine({
        content,
        store: h.store,
        brain: scripted,
        now: () => h.clock.now(),
      });
      h.clock.advance(3000);
      await engine.turn(h.sessionId, CLIENT, {});
      const types = h.store.events(h.sessionId).map((e) => e.type);
      expect(types).toEqual(
        expect.arrayContaining([
          "assumption_recorded",
          "contradiction_flagged",
          "contradiction_repaired",
          "assumption_retracted",
        ]),
      );
      expect(h.store.state(h.sessionId).assumptions).toHaveLength(0);
      const contradiction = h.store.state(h.sessionId).contradictions[0];
      expect(contradiction?.repaired).toBe(true);
    } finally {
      h.cleanup();
    }
  });

  it("records a provider error when the retry call fails, and appends no turn", async () => {
    let calls = 0;
    const flaky: TextModel = {
      name: "flaky",
      generateObject: () => {
        calls += 1;
        if (calls === 1) {
          return Promise.resolve({
            object: {
              action: "probe",
              utterance: "Well done.",
              revealConstraintIds: [],
              evidenceEventIds: [],
              rationaleCode: "overclaim",
            },
            usage: { costUsd: 0 },
          });
        }
        return Promise.reject(new Error("second call failed"));
      },
    };
    const h = setup([], { brain: flaky });
    try {
      await createSession(h);
      await candidate(h, "The API is one POST.");
      h.clock.advance(3000);
      const result = await h.engine.turn(h.sessionId, CLIENT, {});
      expect(result.interviewerTurn).toBeNull();
      const events = h.store.events(h.sessionId);
      expect(events.filter((e) => e.type === "provider_event")).toHaveLength(1);
      expect(events.filter((e) => e.type === "decision_rejected")).toHaveLength(
        1,
      );
    } finally {
      h.cleanup();
    }
  });

  it("refuses a non-UUID session id", async () => {
    const h = setup();
    try {
      await expect(h.engine.turn("nope", CLIENT, {})).rejects.toThrow("UUID");
    } finally {
      h.cleanup();
    }
  });

  it("exposes cost and the createEngine factory", () => {
    const h = setup();
    try {
      const engine = createEngine({
        content,
        store: h.store,
        brain: h.brain,
        now: () => h.clock.now(),
      });
      expect(
        engine.cost(
          { inputTokens: 1_000_000, outputTokens: 0 },
          "gpt-6.1-terra",
        ),
      ).toBeCloseTo(1, 10);
    } finally {
      h.cleanup();
    }
  });

  it("returns hold without a model call once the session has ended", async () => {
    const h = setup();
    try {
      await createSession(h);
      h.clock.advance(1000);
      await h.store.append(h.sessionId, {
        type: "ended",
        payload: { reason: "candidate" },
        origin: "client",
      });
      h.brain.calls.length = 0;
      const result = await h.engine.turn(h.sessionId, CLIENT, {});
      expect(result.gate).toBe("hold");
      expect(result.ended).toBe(true);
      expect(h.brain.calls).toHaveLength(0);
    } finally {
      h.cleanup();
    }
  });
});

describe("time and phases", () => {
  it("forces wrap_up, ends at time after the closing line, and stops calling the brain", async () => {
    const h = setup([], { durationMin: 45 });
    try {
      await createSession(h);
      let forced = false;
      for (let minute = 1; minute <= 60; minute += 1) {
        h.clock.advance(60_000);
        await h.engine.turn(h.sessionId, CLIENT, {});
        const events = h.store.events(h.sessionId);
        const wrap = events.find(
          (e) =>
            e.type === "phase_changed" &&
            e.payload.to === "wrap_up" &&
            e.payload.reason === "time",
        );
        if (wrap) forced = true;
        if (h.store.state(h.sessionId).status === "ended") break;
      }
      expect(forced).toBe(true);
      const state = h.store.state(h.sessionId);
      expect(state.status).toBe("ended");
      expect(state.endedReason).toBe("time");
      const events = h.store.events(h.sessionId);
      const closing = events.at(-2)!;
      const ended = events.at(-1)!;
      expect(closing.type).toBe("interviewer_turn");
      if (closing.type === "interviewer_turn") {
        expect(closing.payload.decision.utterance).toBe(
          content.policy.closingLine,
        );
      }
      expect(ended.type).toBe("ended");
      // Replaying the ledger reproduces equal state.
      const reopened = new LedgerStore({
        dir: h.dir,
        clock: h.clock,
        leaseS: 10,
        recoveryPauseS: 30,
      });
      expect(reopened.state(h.sessionId)).toEqual(h.store.state(h.sessionId));
    } finally {
      h.cleanup();
    }
  });

  it("waits for the candidate to stop, then ends after endGraceS", async () => {
    const h = setup([], { durationMin: 30 });
    try {
      await createSession(h, { durationMin: 30 });
      h.clock.advance(30 * 60_000);
      await h.engine.turn(h.sessionId, CLIENT, { candidateSpeaking: true });
      expect(h.store.state(h.sessionId).status).toBe("active");
      h.clock.advance((content.policy.endGraceS + 1) * 1000);
      const result = await h.engine.turn(h.sessionId, CLIENT, {
        candidateSpeaking: true,
      });
      expect(result.ended).toBe(true);
      expect(h.store.state(h.sessionId).endedReason).toBe("time");
    } finally {
      h.cleanup();
    }
  });

  it("ends with reason budget at the session cap and still appends the closing line", async () => {
    const h = setup([], {
      budget: { sessionBudgetUsd: 0.1, reserveUsd: 0.05 },
    });
    try {
      await createSession(h);
      const turn = await candidate(h, "I would size the queue first.");
      await h.store.append(h.sessionId, {
        type: "interviewer_turn",
        payload: {
          decision: probeDecision([turn.eventId]),
          basedOnVersion: h.store.state(h.sessionId).version,
          usage: { costUsd: 0.06 },
        },
        origin: "server",
      });
      h.clock.advance(3000);
      const result = await h.engine.turn(h.sessionId, CLIENT, {});
      expect(result.ended).toBe(true);
      expect(h.store.state(h.sessionId).endedReason).toBe("budget");
      expect(h.brain.calls).toHaveLength(0);

      const assessed = await assessSession(
        {
          content,
          store: h.store,
          evaluator: createMockEvaluator(),
          model: "gpt-6.2-sol",
        },
        h.sessionId,
        CLIENT,
      );
      expect(assessed.assessment.overall).toBe(2);
      expect(h.store.state(h.sessionId).assessment).not.toBeNull();
    } finally {
      h.cleanup();
    }
  });

  it("marks a phase overrun from the gate context", async () => {
    const h = setup([], { durationMin: 30 });
    try {
      await createSession(h, { durationMin: 30 });
      h.clock.advance(28 * 60_000);
      const result = await h.engine.turn(h.sessionId, CLIENT, {});
      expect(result.ended).toBe(false);
      const state = h.store.state(h.sessionId);
      expect(state.phase).toBe("wrap_up");
    } finally {
      h.cleanup();
    }
  });
});

describe("transcriptOf", () => {
  it("leaves silent wait decisions out of the transcript", () => {
    const base = {
      v: 1,
      sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      sequence: 2,
      serverTime: "2026-12-12T09:00:00.000Z",
    };
    const silent: SessionEvent = {
      ...base,
      eventId: "22222222-2222-4222-8222-222222222222",
      type: "interviewer_turn",
      payload: {
        decision: {
          action: "wait",
          utterance: "",
          revealConstraintIds: [],
          evidenceEventIds: [],
          rationaleCode: "silence_checkin",
        },
        basedOnVersion: 1,
        usage: { costUsd: 0 },
      },
    };
    const spoken: SessionEvent = {
      ...base,
      eventId: "33333333-3333-4333-8333-333333333333",
      type: "interviewer_turn",
      payload: {
        decision: {
          action: "probe",
          utterance: "What breaks first?",
          revealConstraintIds: [],
          evidenceEventIds: ["11111111-1111-4111-8111-111111111111"],
          rationaleCode: "failure_mode",
        },
        basedOnVersion: 1,
        usage: { costUsd: 0 },
      },
    };
    expect(transcriptOf([silent])).toEqual([]);
    expect(transcriptOf([spoken])).toEqual([
      {
        eventId: "33333333-3333-4333-8333-333333333333",
        speaker: "interviewer",
        text: "What breaks first?",
      },
    ]);
  });
});
