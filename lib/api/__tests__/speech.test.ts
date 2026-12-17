/** @jest-environment node */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadContent } from "@/lib/interview/content";
import { createEngine } from "@/lib/interview/engine";
import { FakeClock, LedgerStore } from "@/lib/interview/store";
import { createHeuristicBrain } from "@/lib/providers/mock-brain";
import { createMockEvaluator } from "@/lib/providers/mock-evaluator";
import { setRuntimeForTests, type Runtime } from "@/lib/api/runtime";
import { POST as createSession } from "@/app/api/sessions/route";
import { POST as appendEvent } from "@/app/api/sessions/[id]/events/route";
import { POST as speech } from "@/app/api/sessions/[id]/speech/route";

const content = loadContent();
const CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

interface Harness {
  dir: string;
  runtime: Runtime;
  cleanup: () => void;
}

function install(): Harness {
  const dir = mkdtempSync(join(tmpdir(), "speech-test-"));
  const clock = new FakeClock("2026-12-12T09:00:00.000Z");
  const store = new LedgerStore({ dir, clock, leaseS: 10, recoveryPauseS: 30 });
  const runtime: Runtime = {
    content,
    store,
    engine: createEngine({
      content,
      store,
      brain: createHeuristicBrain(),
      now: () => clock.now(),
    }),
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
    runtime,
    cleanup: () => {
      setRuntimeForTests(null);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function jsonRequest(url: string, body: unknown): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function params(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

const speak = (eventId: string) =>
  jsonRequest("http://127.0.0.1:3000/api/sessions/x/speech", {
    eventId,
    clientId: CLIENT,
  });

async function create(): Promise<string> {
  const response = await createSession(
    jsonRequest("http://127.0.0.1:3000/api/sessions", {
      cardId: "webhook-delivery",
      level: "senior",
      durationMin: 45,
      input: "voice",
      clientId: CLIENT,
    }),
  );
  return ((await response.json()) as { sessionId: string }).sessionId;
}

function openingTurn(h: Harness, id: string) {
  const event = h.runtime.store
    .events(id)
    .find((candidate) => candidate.type === "interviewer_turn");
  if (!event) throw new Error("missing opening turn");
  return event;
}

describe("POST /api/sessions/:id/speech", () => {
  it("returns mock PCM and records its cost", async () => {
    const h = install();
    try {
      const id = await create();
      const turn = openingTurn(h, id);
      const response = await speech(speak(turn.eventId), params(id));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("audio/pcm");
      expect(response.headers.get("x-sample-rate")).toBe("24000");
      const audio = await response.arrayBuffer();
      expect(audio.byteLength).toBeGreaterThan(0);
      const usage = h.runtime.store
        .events(id)
        .find(
          (event) =>
            event.type === "provider_event" &&
            (event.payload as { kind?: string }).kind === "usage",
        );
      expect(usage).toBeDefined();
      const payload = usage?.payload as {
        usage?: { audioSeconds?: number; costUsd?: number };
      };
      expect(payload.usage?.audioSeconds).toBeGreaterThan(0);
      expect(payload.usage?.costUsd).toBeGreaterThan(0);
    } finally {
      h.cleanup();
    }
  });

  it("refuses an event that is not interviewer speech", async () => {
    const h = install();
    try {
      const id = await create();
      const response = await speech(
        speak("99999999-9999-4999-8999-999999999999"),
        params(id),
      );
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: "not_speech",
      });
    } finally {
      h.cleanup();
    }
  });

  it("refuses a candidate turn id", async () => {
    const h = install();
    try {
      const id = await create();
      const candidate = "88888888-8888-4888-8888-888888888888";
      const appended = await appendEvent(
        jsonRequest(`http://127.0.0.1:3000/api/sessions/${id}/events`, {
          clientId: CLIENT,
          eventId: candidate,
          type: "candidate_turn",
          payload: {
            text: "An answer.",
            source: "text",
            startedAt: "2026-12-12T09:00:01.000Z",
            endedAt: "2026-12-12T09:00:02.000Z",
          },
        }),
        params(id),
      );
      expect(appended.status).toBe(200);
      const response = await speech(speak(candidate), params(id));
      expect(response.status).toBe(400);
    } finally {
      h.cleanup();
    }
  });

  it("refuses while paused and after the end", async () => {
    const h = install();
    try {
      const id = await create();
      const turn = openingTurn(h, id);
      await appendEvent(
        jsonRequest(`http://127.0.0.1:3000/api/sessions/${id}/events`, {
          clientId: CLIENT,
          eventId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          type: "paused",
          payload: { reason: "candidate" },
        }),
        params(id),
      );
      expect((await speech(speak(turn.eventId), params(id))).status).toBe(409);
      await appendEvent(
        jsonRequest(`http://127.0.0.1:3000/api/sessions/${id}/events`, {
          clientId: CLIENT,
          eventId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          type: "resumed",
          payload: {},
        }),
        params(id),
      );
      await appendEvent(
        jsonRequest(`http://127.0.0.1:3000/api/sessions/${id}/events`, {
          clientId: CLIENT,
          eventId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          type: "ended",
          payload: { reason: "candidate" },
        }),
        params(id),
      );
      expect((await speech(speak(turn.eventId), params(id))).status).toBe(409);
    } finally {
      h.cleanup();
    }
  });

  it("refuses when the session or daily budget is spent", async () => {
    const h = install();
    try {
      const id = await create();
      const turn = openingTurn(h, id);
      h.runtime.sessionBudgetUsd = 0.04;
      const session = await speech(speak(turn.eventId), params(id));
      expect(session.status).toBe(409);
      await expect(session.json()).resolves.toMatchObject({
        error: "budget_exhausted",
        scope: "session",
      });
      h.runtime.sessionBudgetUsd = 3;
      h.runtime.dailyBudgetUsd = 0;
      const daily = await speech(speak(turn.eventId), params(id));
      expect(daily.status).toBe(409);
      await expect(daily.json()).resolves.toMatchObject({
        error: "budget_exhausted",
        scope: "daily",
      });
    } finally {
      h.cleanup();
    }
  });

  it("needs OPENAI_API_KEY in live mode", async () => {
    const h = install();
    try {
      const id = await create();
      const turn = openingTurn(h, id);
      h.runtime.providerMode = "live";
      const response = await speech(speak(turn.eventId), params(id));
      expect(response.status).toBe(503);
      const body = (await response.json()) as { message: string };
      expect(body.message).toContain("OPENAI_API_KEY");
    } finally {
      h.cleanup();
    }
  });

  it("proxies streamed PCM in live mode and records usage", async () => {
    const h = install();
    const spy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Uint8Array(48_000), {
        status: 200,
        headers: { "content-type": "audio/pcm" },
      }),
    );
    try {
      const id = await create();
      const turn = openingTurn(h, id);
      h.runtime.providerMode = "live";
      h.runtime.apiKey = "sk-test-key";
      const response = await speech(speak(turn.eventId), params(id));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("audio/pcm");
      const audio = await response.arrayBuffer();
      expect(audio.byteLength).toBe(48_000);
      const init = spy.mock.calls[0]![1] as RequestInit;
      if (typeof init.body !== "string")
        throw new Error("expected a JSON body");
      const body = JSON.parse(init.body) as Record<string, unknown>;
      expect(body.response_format).toBe("pcm");
      expect(body.stream_format).toBe("audio");
      expect(body).not.toHaveProperty("instructions");
      const usage = h.runtime.store
        .events(id)
        .find(
          (event) =>
            event.type === "provider_event" &&
            (event.payload as { kind?: string }).kind === "usage",
        );
      const payload = usage?.payload as {
        usage?: { audioSeconds?: number; costUsd?: number };
      };
      expect(payload.usage?.audioSeconds).toBeCloseTo(1, 6);
      expect(payload.usage?.costUsd).toBeGreaterThan(0);
    } finally {
      spy.mockRestore();
      h.cleanup();
    }
  });

  it("records usage when the listener cancels the stream", async () => {
    const h = install();
    const spy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(24_000));
            controller.enqueue(new Uint8Array(24_000));
            controller.close();
          },
        }),
        { status: 200, headers: { "content-type": "audio/pcm" } },
      ),
    );
    try {
      const id = await create();
      const turn = openingTurn(h, id);
      h.runtime.providerMode = "live";
      h.runtime.apiKey = "sk-test-key";
      const response = await speech(speak(turn.eventId), params(id));
      const reader = response.body!.getReader();
      await reader.read();
      await reader.cancel();
      const usage = h.runtime.store
        .events(id)
        .find(
          (event) =>
            event.type === "provider_event" &&
            (event.payload as { kind?: string }).kind === "usage",
        );
      const payload = usage?.payload as {
        usage?: { audioSeconds?: number; costUsd?: number };
      };
      expect(payload.usage?.audioSeconds).toBeCloseTo(0.5, 6);
      expect(payload.usage?.costUsd).toBeGreaterThan(0);
    } finally {
      spy.mockRestore();
      h.cleanup();
    }
  });
});
