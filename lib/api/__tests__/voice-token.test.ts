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
import { POST as voiceToken } from "@/app/api/sessions/[id]/voice-token/route";
import { GET as getBudget } from "@/app/api/budget/route";

const content = loadContent();
const CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

interface Harness {
  dir: string;
  runtime: Runtime;
  cleanup: () => void;
}

function install(): Harness {
  const dir = mkdtempSync(join(tmpdir(), "voice-token-test-"));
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

const tokenRequest = (body: unknown = { clientId: CLIENT }) =>
  new Request("http://127.0.0.1:3000/api/sessions/x/voice-token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function create(input: "voice" | "text" = "voice"): Promise<string> {
  const response = await createSession(
    jsonRequest("http://127.0.0.1:3000/api/sessions", {
      cardId: "webhook-delivery",
      level: "senior",
      durationMin: 45,
      input,
      clientId: CLIENT,
    }),
  );
  const body = (await response.json()) as { sessionId: string };
  return body.sessionId;
}

async function append(
  id: string,
  type: string,
  payload: unknown,
  eventId: string,
) {
  return appendEvent(
    jsonRequest(`http://127.0.0.1:3000/api/sessions/${id}/events`, {
      clientId: CLIENT,
      eventId,
      type,
      payload,
    }),
    params(id),
  );
}

describe("GET /api/budget voice availability", () => {
  it("reports voice available on the mock provider", async () => {
    const h = install();
    try {
      const body = (await getBudget().json()) as {
        providerMode: string;
        voiceAvailable: boolean;
        voiceUnavailableReason: string | null;
      };
      expect(body.providerMode).toBe("mock");
      expect(body.voiceAvailable).toBe(true);
      expect(body.voiceUnavailableReason).toBeNull();
    } finally {
      h.cleanup();
    }
  });

  it("explains why live voice is off without a key", async () => {
    const h = install();
    try {
      h.runtime.providerMode = "live";
      const body = (await getBudget().json()) as {
        voiceAvailable: boolean;
        voiceUnavailableReason: string | null;
      };
      expect(body.voiceAvailable).toBe(false);
      expect(body.voiceUnavailableReason).toContain("OPENAI_API_KEY");
    } finally {
      h.cleanup();
    }
  });

  it("explains why live voice is off when today's budget is spent", async () => {
    const h = install();
    try {
      h.runtime.providerMode = "live";
      h.runtime.apiKey = "sk-test";
      h.runtime.dailyBudgetUsd = 0;
      const body = (await getBudget().json()) as {
        voiceAvailable: boolean;
        voiceUnavailableReason: string | null;
      };
      expect(body.voiceAvailable).toBe(false);
      expect(body.voiceUnavailableReason).toContain("budget");
    } finally {
      h.cleanup();
    }
  });
});

describe("POST /api/sessions/:id/voice-token", () => {
  it("returns a mock token with general and card keywords", async () => {
    const h = install();
    try {
      const id = await create();
      const response = await voiceToken(tokenRequest(), params(id));
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        mode: string;
        token: unknown;
        model: string;
        keywords: string[];
      };
      expect(body.mode).toBe("mock");
      expect(body.token).toBeNull();
      expect(body.model).toBe("gpt-live-transcribe");
      expect(body.keywords).toContain("throughput");
      expect(body.keywords).toContain("webhook");
      expect(new Set(body.keywords).size).toBe(body.keywords.length);
    } finally {
      h.cleanup();
    }
  });

  it("refuses a text-mode session", async () => {
    const h = install();
    try {
      const id = await create("text");
      const response = await voiceToken(tokenRequest(), params(id));
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: "not_voice",
      });
    } finally {
      h.cleanup();
    }
  });

  it("requires a clientId", async () => {
    const h = install();
    try {
      const id = await create();
      const response = await voiceToken(tokenRequest({}), params(id));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: "invalid_request",
      });
    } finally {
      h.cleanup();
    }
  });

  it("maps an unknown session to 404 and a malformed id to 400", async () => {
    const h = install();
    try {
      const missing = await voiceToken(
        tokenRequest(),
        params("99999999-9999-4999-8999-999999999999"),
      );
      expect(missing.status).toBe(404);
      const malformed = await voiceToken(tokenRequest(), params("not-a-uuid"));
      expect(malformed.status).toBe(400);
    } finally {
      h.cleanup();
    }
  });

  it("refuses while paused", async () => {
    const h = install();
    try {
      const id = await create();
      await append(
        id,
        "paused",
        { reason: "candidate" },
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      );
      const response = await voiceToken(tokenRequest(), params(id));
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: "session_paused",
      });
    } finally {
      h.cleanup();
    }
  });

  it("refuses after the session ended", async () => {
    const h = install();
    try {
      const id = await create();
      await append(
        id,
        "ended",
        { reason: "candidate" },
        "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      );
      const response = await voiceToken(tokenRequest(), params(id));
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: "session_ended",
      });
    } finally {
      h.cleanup();
    }
  });

  it("refuses when the session budget is spent", async () => {
    const h = install();
    try {
      const id = await create();
      h.runtime.sessionBudgetUsd = 0.04;
      const response = await voiceToken(tokenRequest(), params(id));
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: "budget_exhausted",
        scope: "session",
      });
    } finally {
      h.cleanup();
    }
  });

  it("refuses when today's budget is spent", async () => {
    const h = install();
    try {
      const id = await create();
      h.runtime.dailyBudgetUsd = 0;
      const response = await voiceToken(tokenRequest(), params(id));
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: "budget_exhausted",
        scope: "daily",
      });
    } finally {
      h.cleanup();
    }
  });

  it("names OPENAI_API_KEY when live mode has no key", async () => {
    const h = install();
    try {
      const id = await create();
      h.runtime.providerMode = "live";
      const response = await voiceToken(tokenRequest(), params(id));
      expect(response.status).toBe(503);
      const body = (await response.json()) as {
        error: string;
        message: string;
      };
      expect(body.error).toBe("voice_unavailable");
      expect(body.message).toContain("OPENAI_API_KEY");
    } finally {
      h.cleanup();
    }
  });

  it("mints a live token without exposing the API key", async () => {
    const h = install();
    const spy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          value: "ek_live_secret",
          expires_at: 1797069600,
          session: {
            type: "transcription",
            audio: {
              input: {
                transcription: { model: "gpt-live-transcribe" },
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    try {
      const id = await create();
      h.runtime.providerMode = "live";
      h.runtime.apiKey = "sk-test-key";
      const response = await voiceToken(tokenRequest(), params(id));
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toContain("ek_live_secret");
      expect(text).toContain(new Date(1797069600 * 1000).toISOString());
      expect(text).not.toContain("sk-test-key");
      const init = spy.mock.calls[0]![1] as RequestInit;
      const headers = (init.headers ?? {}) as Record<string, string>;
      expect(headers.authorization).toBe("Bearer sk-test-key");
      if (typeof init.body !== "string")
        throw new Error("expected a JSON body");
      const body = JSON.parse(init.body) as {
        session: { type: string };
      };
      expect(body.session.type).toBe("transcription");
    } finally {
      spy.mockRestore();
      h.cleanup();
    }
  });
});
