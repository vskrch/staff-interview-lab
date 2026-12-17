/** @jest-environment node */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadContent } from "@/lib/interview/content";
import { createEngine, type Engine } from "@/lib/interview/engine";
import { FakeClock, LedgerStore } from "@/lib/interview/store";
import type { TextModel } from "@/lib/interview/types";
import { createHeuristicBrain } from "@/lib/providers/mock-brain";
import { createMockEvaluator } from "@/lib/providers/mock-evaluator";
import { setRuntimeForTests, type Runtime } from "@/lib/api/runtime";
import { POST as createSession } from "@/app/api/sessions/route";
import { POST as appendEvent } from "@/app/api/sessions/[id]/events/route";
import { POST as hint } from "@/app/api/sessions/[id]/hint/route";
import { POST as speech } from "@/app/api/sessions/[id]/speech/route";

const content = loadContent();
const CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

interface Harness {
  dir: string;
  clock: FakeClock;
  store: LedgerStore;
  runtime: Runtime;
  brainCalls: () => number;
  cleanup: () => void;
}

function install(): Harness {
  const dir = mkdtempSync(join(tmpdir(), "hint-test-"));
  const clock = new FakeClock("2026-12-12T09:00:00.000Z");
  const store = new LedgerStore({ dir, clock, leaseS: 10, recoveryPauseS: 30 });
  const inner = createHeuristicBrain();
  let calls = 0;
  const brain: TextModel = {
    name: "counting-mock",
    generateObject: (input) => {
      calls += 1;
      return inner.generateObject(input);
    },
  };
  const engine = createEngine({
    content,
    store,
    brain,
    now: () => clock.now(),
  });
  const runtime: Runtime = {
    content,
    store,
    engine,
    decisionModel: "mock",
    evaluator: createMockEvaluator(),
    sessionBudgetUsd: 3,
    dailyBudgetUsd: 10,
    transcribeModel: "gpt-live-transcribe",
    ttsModel: "gpt-4o-mini-tts",
    apiKey: null,
    evaluatorModel: "mock",
    providerMode: "mock",
  };
  setRuntimeForTests(runtime);
  return {
    dir,
    clock,
    store,
    runtime,
    brainCalls: () => calls,
    cleanup: () => {
      setRuntimeForTests(null);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function jsonRequest(url: string, method: string, body?: unknown): Request {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function params(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

async function create(
  mode: "interview" | "guided" = "guided",
): Promise<string> {
  const response = await createSession(
    jsonRequest("http://127.0.0.1:3000/api/sessions", "POST", {
      cardId: "webhook-delivery",
      level: "senior",
      durationMin: 45,
      input: "text",
      mode,
      clientId: CLIENT,
    }),
  );
  const body = (await response.json()) as { sessionId: string };
  return body.sessionId;
}

async function postHint(
  id: string,
  eventId: string,
): Promise<{
  status: number;
  body: {
    event?: { payload: { level: number; text: string } };
    stored?: boolean;
    error?: string;
  };
}> {
  const response = await hint(
    jsonRequest(`http://127.0.0.1:3000/api/sessions/${id}/hint`, "POST", {
      eventId,
      clientId: CLIENT,
    }),
    params(id),
  );
  return { status: response.status, body: (await response.json()) as never };
}

async function clientEvent(
  id: string,
  eventId: string,
  type: string,
  payload: unknown,
): Promise<void> {
  const response = await appendEvent(
    jsonRequest(`http://127.0.0.1:3000/api/sessions/${id}/events`, "POST", {
      clientId: CLIENT,
      eventId,
      type,
      payload,
    }),
    params(id),
  );
  expect(response.status).toBe(200);
}

const HINTS = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
  "44444444-4444-4444-8444-444444444444",
  "55555555-5555-4555-8555-555555555555",
];

describe("POST /api/sessions/:id/hint", () => {
  it("refuses a session that is not guided", async () => {
    const h = install();
    try {
      const id = await create("interview");
      const result = await postHint(id, HINTS[0]!);
      expect(result.status).toBe(409);
      expect(result.body.error).toBe("not_guided");
      expect(h.store.events(id).some((e) => e.type === "hint_given")).toBe(
        false,
      );
    } finally {
      h.cleanup();
    }
  });

  it("refuses a paused session", async () => {
    const h = install();
    try {
      const id = await create();
      await clientEvent(id, HINTS[4]!, "paused", { reason: "candidate" });
      const result = await postHint(id, HINTS[0]!);
      expect(result.status).toBe(409);
      expect(result.body.error).toBe("session_paused");
    } finally {
      h.cleanup();
    }
  });

  it("refuses an ended session", async () => {
    const h = install();
    try {
      const id = await create();
      await clientEvent(id, HINTS[4]!, "ended", { reason: "candidate" });
      const result = await postHint(id, HINTS[0]!);
      expect(result.status).toBe(409);
      expect(result.body.error).toBe("session_ended");
    } finally {
      h.cleanup();
    }
  });

  it("refuses while a decision is in flight", async () => {
    const h = install();
    try {
      const id = await create();
      const stub = Object.create(h.runtime.engine) as Engine;
      stub.decisionInFlight = () => true;
      h.runtime.engine = stub;
      const result = await postHint(id, HINTS[0]!);
      expect(result.status).toBe(409);
      expect(result.body.error).toBe("decision_in_flight");
    } finally {
      h.cleanup();
    }
  });

  it("escalates 1, 2, 3, then the no-more-hints line without a brain call", async () => {
    const h = install();
    try {
      const id = await create();
      const before = h.brainCalls();
      const levels: number[] = [];
      const texts: string[] = [];
      for (const eventId of HINTS.slice(0, 4)) {
        const result = await postHint(id, eventId);
        expect(result.status).toBe(200);
        levels.push(result.body.event!.payload.level);
        texts.push(result.body.event!.payload.text);
      }
      expect(levels).toEqual([1, 2, 3, 4]);
      expect(texts[0]).not.toBe(texts[1]);
      expect(texts[3]).toBe(content.policy.noMoreHintsLine);
      expect(h.brainCalls()).toBe(before);
      expect(h.runtime.engine.decisionInFlight(id)).toBe(false);
      const state = h.store.state(id);
      expect(state.hintCount).toBe(4);
      expect(state.hintLevels.requirements).toBe(4);
      // A hint restarts the gate's silence timer like an interviewer turn.
      expect(state.lastInterviewerAt).toBe(h.clock.now().toISOString());
    } finally {
      h.cleanup();
    }
  });

  it("advances levels when hint requests run concurrently", async () => {
    const h = install();
    try {
      const id = await create();
      const [first, second] = await Promise.all([
        postHint(id, HINTS[0]!),
        postHint(id, HINTS[1]!),
      ]);
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(
        [
          first.body.event!.payload.level,
          second.body.event!.payload.level,
        ].sort(),
      ).toEqual([1, 2]);
      expect(h.store.state(id).hintCount).toBe(2);
    } finally {
      h.cleanup();
    }
  });

  it("returns the stored event for a repeated eventId and appends nothing", async () => {
    const h = install();
    try {
      const id = await create();
      const first = await postHint(id, HINTS[0]!);
      expect(first.body.stored).toBe(false);
      const count = h.store.events(id).length;
      const second = await postHint(id, HINTS[0]!);
      expect(second.status).toBe(200);
      expect(second.body.stored).toBe(true);
      expect(second.body.event).toEqual(first.body.event);
      expect(h.store.events(id)).toHaveLength(count);
      expect(h.store.state(id).hintCount).toBe(1);
    } finally {
      h.cleanup();
    }
  });

  it("refuses to return a stored event of another type for a reused eventId", async () => {
    const h = install();
    try {
      const id = await create();
      const rejectedId = "66666666-6666-4666-8666-666666666666";
      await h.store.append(id, {
        type: "decision_rejected",
        payload: {
          reasons: ["constraint:level:regions"],
          raw: { utterance: "secret hidden probe text" },
          attempt: 1,
          usage: { costUsd: 0 },
        },
        origin: "server",
        eventId: rejectedId,
      });
      const result = await postHint(id, rejectedId);
      expect(result.status).toBe(409);
      expect(result.body.error).toBe("state_conflict");
      expect(JSON.stringify(result.body)).not.toContain(
        "secret hidden probe text",
      );
    } finally {
      h.cleanup();
    }
  });

  it("restarts at level 1 in the next phase", async () => {
    const h = install();
    try {
      const id = await create();
      expect((await postHint(id, HINTS[0]!)).body.event!.payload.level).toBe(1);
      expect((await postHint(id, HINTS[1]!)).body.event!.payload.level).toBe(2);
      await h.store.append(id, {
        type: "phase_changed",
        payload: { from: "requirements", to: "estimation", reason: "decision" },
        origin: "server",
      });
      const next = await postHint(id, HINTS[2]!);
      expect(next.status).toBe(200);
      expect(next.body.event!.payload.level).toBe(1);
    } finally {
      h.cleanup();
    }
  });

  it("lets /speech speak a hint", async () => {
    const h = install();
    try {
      const id = await create();
      await postHint(id, HINTS[0]!);
      const response = await speech(
        jsonRequest(`http://127.0.0.1:3000/api/sessions/${id}/speech`, "POST", {
          eventId: HINTS[0]!,
          clientId: CLIENT,
        }),
        params(id),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("audio/pcm");
    } finally {
      h.cleanup();
    }
  });
});
