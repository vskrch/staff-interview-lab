/** @jest-environment node */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fold, stateAt } from "../fold";
import { FakeClock, LedgerStore } from "../store";
import type { SessionConfig, SessionEvent } from "../types";

function config(sessionId: string): SessionConfig {
  const hash = "0".repeat(64);
  return {
    sessionId,
    cardId: "webhook-delivery",
    cardVersion: 1,
    level: "senior",
    mode: "interview",
    input: "text",
    durationMin: 60,
    content: {
      interviewerPrompt: { version: "interviewer.v1", hash },
      evaluatorPrompt: { version: "evaluator.v1", hash },
      rubric: { version: "rubric.v1", hash },
      policy: { version: "policy.v1", hash },
    },
  };
}

async function sixtyMinuteLedger(): Promise<SessionEvent[]> {
  const dir = mkdtempSync(join(tmpdir(), "replay-"));
  const clock = new FakeClock("2026-12-12T09:00:00.000Z");
  const store = new LedgerStore({
    dir,
    clock,
    leaseS: 10,
    recoveryPauseS: 1e9,
  });
  try {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    await store.create(config(sessionId), {
      action: "wait",
      utterance: "",
      revealConstraintIds: [],
      evidenceEventIds: [],
      rationaleCode: "requirement_gap",
    });
    for (let minute = 1; minute <= 59; minute += 1) {
      clock.advance(60_000);
      const candidate = await store.append(sessionId, {
        type: "candidate_turn",
        payload: {
          text: `Minute ${String(minute)} answer about the outbox.`,
          source: "text",
          startedAt: clock.now().toISOString(),
          endedAt: clock.now().toISOString(),
        },
        origin: "client",
      });
      await store.append(sessionId, {
        type: "interviewer_turn",
        payload: {
          decision: {
            action: "probe",
            utterance: `What breaks at minute ${String(minute)}?`,
            revealConstraintIds: [],
            evidenceEventIds: [candidate.eventId],
            rationaleCode: "failure_mode",
          },
          basedOnVersion: 0,
          usage: { costUsd: 0 },
        },
        origin: "server",
      });
    }
    clock.advance(60_000);
    await store.append(sessionId, {
      type: "ended",
      payload: { reason: "time" },
      origin: "server",
    });
    return store.events(sessionId);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("stateAt", () => {
  it("equals fold of the prefix for every sequence in a 60-minute ledger", async () => {
    const events = await sixtyMinuteLedger();
    expect(events.length).toBeGreaterThan(100);
    for (const event of events) {
      const prefix = events.filter((item) => item.sequence <= event.sequence);
      expect(stateAt(events, event.sequence)).toEqual(fold(prefix));
    }
  });

  it("answers an early prefix even when a later event is malformed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "replay-prefix-"));
    const clock = new FakeClock("2026-12-12T09:00:00.000Z");
    const store = new LedgerStore({
      dir,
      clock,
      leaseS: 10,
      recoveryPauseS: 1e9,
    });
    try {
      const sessionId = "33333333-3333-4333-8333-333333333333";
      await store.create(config(sessionId), {
        action: "wait",
        utterance: "",
        revealConstraintIds: [],
        evidenceEventIds: [],
        rationaleCode: "requirement_gap",
      });
      const events = store.events(sessionId);
      const first = events[0];
      expect(first).toBeDefined();
      const at = first?.sequence ?? 0;
      const expected = stateAt(events, at);
      events.push({
        v: 1,
        eventId: "44444444-4444-4444-8444-444444444444",
        sessionId,
        sequence: at + 1,
        serverTime: "not-a-date",
        type: "provider_event",
        payload: { kind: "usage", detail: {} },
      });
      expect(stateAt(events, at)).toEqual(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an empty ledger and one that does not start at session_started", () => {
    expect(() => stateAt([], 1)).toThrow("Cannot fold an empty ledger");
    const wrong = [
      {
        v: 1,
        eventId: "55555555-5555-4555-8555-555555555555",
        sessionId: "11111111-1111-4111-8111-111111111111",
        sequence: 1,
        serverTime: "2026-12-12T09:00:00.000Z",
        type: "candidate_turn",
        payload: {
          text: "No session_started",
          source: "text",
          startedAt: "2026-12-12T09:00:00.000Z",
          endedAt: "2026-12-12T09:00:00.000Z",
        },
      },
    ] as SessionEvent[];
    expect(() => stateAt(wrong, 1)).toThrow(
      "The first event must be session_started",
    );
  });

  it("extends a cached prefix when asked for a later sequence", async () => {
    const events = await sixtyMinuteLedger();
    const early = stateAt(events, 5);
    expect(early).toEqual(fold(events.filter((e) => e.sequence <= 5)));
    const last = events.at(-1)?.sequence ?? 0;
    expect(stateAt(events, last)).toEqual(fold(events));
  });

  it("rebuilds its checkpoints when the same ledger array grows", async () => {
    const events = await sixtyMinuteLedger();
    const last = events.at(-1);
    expect(last).toBeDefined();
    const end = last?.sequence ?? 0;
    const before = stateAt(events, end);
    events.push({
      v: 1,
      eventId: "99999999-1111-4111-8111-111111111111",
      sessionId: "11111111-1111-4111-8111-111111111111",
      sequence: end + 1,
      serverTime: "2026-12-12T10:01:00.000Z",
      type: "provider_event",
      payload: { kind: "usage", detail: { stage: "appended" } },
    });
    expect(stateAt(events, end + 1)).toEqual(fold(events));
    expect(stateAt(events, end)).toEqual(before);
  });

  it("keeps a 10,000-event scrub step under the 50 ms p95 budget", () => {
    const started = Date.parse("2026-12-12T09:00:00.000Z");
    const events: SessionEvent[] = [
      {
        v: 1,
        eventId: "11111111-1111-4111-8111-111111111111",
        sessionId: "22222222-2222-4222-8222-222222222222",
        sequence: 1,
        serverTime: new Date(started).toISOString(),
        type: "session_started",
        payload: config("22222222-2222-4222-8222-222222222222"),
      },
    ];
    for (let index = 2; index <= 10_000; index += 1) {
      events.push({
        v: 1,
        eventId: `${String(index).padStart(8, "0")}-1111-4111-8111-111111111111`,
        sessionId: "22222222-2222-4222-8222-222222222222",
        sequence: index,
        serverTime: new Date(started + index * 1000).toISOString(),
        type: "provider_event",
        payload: { kind: "latency", detail: { stage: "scrub" } },
      });
    }
    const timings: number[] = [];
    for (let sample = 0; sample < 30; sample += 1) {
      const at = 9000 + sample;
      const begin = performance.now();
      stateAt(events, at);
      timings.push(performance.now() - begin);
    }
    timings.sort((a, b) => a - b);
    const p95 = timings[Math.ceil(0.95 * timings.length) - 1]!;
    expect(p95).toBeLessThan(50);
  });
});
