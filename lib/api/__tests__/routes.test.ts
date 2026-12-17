/** @jest-environment node */
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadContent } from "@/lib/interview/content";
import { createEngine } from "@/lib/interview/engine";
import { FakeClock, LedgerStore } from "@/lib/interview/store";
import { validateDecision } from "@/lib/interview/validate";
import { createHeuristicBrain } from "@/lib/providers/mock-brain";
import { createMockEvaluator } from "@/lib/providers/mock-evaluator";
import { setRuntimeForTests, type Runtime } from "@/lib/api/runtime";
import {
  POST as createSession,
  GET as listSessions,
} from "@/app/api/sessions/route";
import {
  GET as getSession,
  DELETE as deleteSession,
} from "@/app/api/sessions/[id]/route";
import { POST as appendEvent } from "@/app/api/sessions/[id]/events/route";
import { POST as turn } from "@/app/api/sessions/[id]/turn/route";
import { POST as assess } from "@/app/api/sessions/[id]/assessment/route";
import { GET as exportSession } from "@/app/api/sessions/[id]/export/route";
import { GET as getBudget } from "@/app/api/budget/route";

const content = loadContent();
const CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OTHER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

interface Harness {
  dir: string;
  clock: FakeClock;
  store: LedgerStore;
  runtime: Runtime;
  cleanup: () => void;
}

function install(): Harness {
  const dir = mkdtempSync(join(tmpdir(), "api-test-"));
  const clock = new FakeClock("2026-12-12T09:00:00.000Z");
  const store = new LedgerStore({ dir, clock, leaseS: 10, recoveryPauseS: 30 });
  const brain = createHeuristicBrain();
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

async function create(): Promise<{
  sessionId: string;
  body: { sessionId: string; publicCard: { id: string } };
}> {
  const response = await createSession(
    jsonRequest("http://127.0.0.1:3000/api/sessions", "POST", {
      cardId: "webhook-delivery",
      level: "senior",
      durationMin: 45,
      input: "text",
      clientId: CLIENT,
    }),
  );
  const body = (await response.json()) as {
    sessionId: string;
    publicCard: { id: string };
  };
  return { sessionId: body.sessionId, body };
}

function params(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

describe("budget routes", () => {
  it("blocks a new session when today's budget cannot cover it", async () => {
    const h = install();
    try {
      h.runtime.dailyBudgetUsd = 0.01;
      const response = await createSession(
        jsonRequest("http://127.0.0.1:3000/api/sessions", "POST", {
          cardId: "webhook-delivery",
          level: "senior",
          durationMin: 45,
          input: "text",
          clientId: CLIENT,
        }),
      );
      expect(response.status).toBe(409);
      const body = (await response.json()) as {
        error: string;
        message: string;
        scope: string;
      };
      expect(body.error).toBe("budget_exhausted");
      expect(body.scope).toBe("daily");
      expect(body.message).toContain("DAILY_BUDGET_USD");
    } finally {
      h.cleanup();
    }
  });

  it("refuses a session budget at or below the evaluator reserve", async () => {
    const h = install();
    try {
      h.runtime.sessionBudgetUsd = 0.2;
      const response = await createSession(
        jsonRequest("http://127.0.0.1:3000/api/sessions", "POST", {
          cardId: "webhook-delivery",
          level: "senior",
          durationMin: 45,
          input: "text",
          clientId: CLIENT,
        }),
      );
      expect(response.status).toBe(409);
      const body = (await response.json()) as {
        error: string;
        message: string;
        scope: string;
      };
      expect(body.error).toBe("budget_exhausted");
      expect(body.scope).toBe("session");
      expect(body.message).toContain("SESSION_BUDGET_USD");
    } finally {
      h.cleanup();
    }
  });

  it("reports today's spend, the remaining budget and stale prices", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      await h.store.append(sessionId, {
        type: "interviewer_turn",
        payload: {
          decision: {
            action: "wait",
            utterance: "",
            revealConstraintIds: [],
            evidenceEventIds: [],
            rationaleCode: "requirement_gap",
          },
          basedOnVersion: 2,
          usage: { costUsd: 0.5 },
        },
        origin: "server",
      });
      const first = getBudget();
      const body = (await first.json()) as {
        dailySpendUsd: number;
        availableUsd: number;
        stalePrices: unknown[];
      };
      expect(body.dailySpendUsd).toBeCloseTo(0.5, 10);
      expect(body.availableUsd).toBeCloseTo(9.5, 10);
      expect(body.stalePrices).toEqual([]);

      h.clock.advance(91 * 86_400_000);
      const later = (await getBudget().json()) as {
        stalePrices: { model: string }[];
      };
      expect(later.stalePrices.map((price) => price.model)).toContain(
        "gpt-6.2-sol",
      );

      h.clock.advance(86_400_000);
      const next = (await getBudget().json()) as {
        dailySpendUsd: number;
      };
      expect(next.dailySpendUsd).toBe(0);
    } finally {
      h.cleanup();
    }
  });
});

describe("GET /api/sessions/:id/export", () => {
  it("requires a clientId", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      const response = await exportSession(
        new Request(`http://127.0.0.1:3000/api/sessions/${sessionId}/export`),
        params(sessionId),
      );
      expect(response.status).toBe(400);
    } finally {
      h.cleanup();
    }
  });

  it("rejects a format other than json or md with 400", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      const response = await exportSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/export?format=xml&clientId=${CLIENT}`,
        ),
        params(sessionId),
      );
      expect(response.status).toBe(400);
    } finally {
      h.cleanup();
    }
  });

  it("serves the ledger as JSON and the debrief as Markdown", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      const json = await exportSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/export?clientId=${CLIENT}`,
        ),
        params(sessionId),
      );
      expect(json.status).toBe(200);
      expect(json.headers.get("content-disposition")).toContain(".json");
      const body = (await json.json()) as { events: { type: string }[] };
      expect(body.events.map((event) => event.type)).toEqual([
        "session_started",
        "interviewer_turn",
      ]);

      const markdown = await exportSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/export?format=md&clientId=${CLIENT}`,
        ),
        params(sessionId),
      );
      expect(markdown.status).toBe(200);
      expect(markdown.headers.get("content-type")).toContain("text/markdown");
      expect(await markdown.text()).toContain("# Debrief:");
    } finally {
      h.cleanup();
    }
  });
});

describe("POST /api/sessions/:id/assessment", () => {
  it("runs once, stores the assessment, and returns it on a second call", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      await appendEvent(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/events`,
          "POST",
          {
            clientId: CLIENT,
            eventId: "99999999-9999-4999-8999-999999999999",
            type: "candidate_turn",
            payload: {
              text: "I would keep the outbox in the same database and drain it with workers.",
              source: "text",
              startedAt: "2026-12-12T09:00:01.000Z",
              endedAt: "2026-12-12T09:00:02.000Z",
            },
          },
        ),
        params(sessionId),
      );
      await appendEvent(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/events`,
          "POST",
          {
            clientId: CLIENT,
            eventId: "88888888-8888-4888-8888-888888888888",
            type: "ended",
            payload: { reason: "candidate" },
          },
        ),
        params(sessionId),
      );

      const first = await assess(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/assessment`,
          "POST",
          { clientId: CLIENT },
        ),
        params(sessionId),
      );
      expect(first.status).toBe(200);
      const body = (await first.json()) as {
        assessment: { overall: number | null };
        stored: boolean;
      };
      expect(body.stored).toBe(false);
      expect(body.assessment.overall).toBe(2);
      expect(
        h.store
          .events(sessionId)
          .filter((event) => event.type === "assessment_created"),
      ).toHaveLength(1);

      const second = await assess(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/assessment`,
          "POST",
          { clientId: CLIENT },
        ),
        params(sessionId),
      );
      expect(second.status).toBe(200);
      expect(((await second.json()) as { stored: boolean }).stored).toBe(true);
      expect(
        h.store
          .events(sessionId)
          .filter((event) => event.type === "assessment_created"),
      ).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  it("refuses an active session with 409", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      const response = await assess(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/assessment`,
          "POST",
          { clientId: CLIENT },
        ),
        params(sessionId),
      );
      expect(response.status).toBe(409);
      expect(((await response.json()) as { error: string }).error).toBe(
        "session_active",
      );
    } finally {
      h.cleanup();
    }
  });
});

describe("POST /api/sessions", () => {
  it("creates a session and returns the public card only", async () => {
    const h = install();
    try {
      const response = await createSession(
        jsonRequest("http://127.0.0.1:3000/api/sessions", "POST", {
          cardId: "webhook-delivery",
          level: "staff",
          durationMin: 30,
          input: "text",
          clientId: CLIENT,
        }),
      );
      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.sessionId).toMatch(/^[0-9a-f-]{36}$/);
      expect(Object.keys(body.publicCard).sort()).toEqual([
        "id",
        "levels",
        "prompt",
        "title",
      ]);
      const events = h.store.events(body.sessionId);
      expect(events.map((e) => e.type)).toEqual([
        "session_started",
        "interviewer_turn",
      ]);
      expect(events[0]!.payload).toMatchObject({
        level: "staff",
        durationMin: 30,
        cardId: "webhook-delivery",
      });
    } finally {
      h.cleanup();
    }
  });

  it("rejects a path-like cardId with 400 before touching the filesystem", async () => {
    const h = install();
    try {
      const response = await createSession(
        jsonRequest("http://127.0.0.1:3000/api/sessions", "POST", {
          cardId: "../policy",
          level: "senior",
          durationMin: 45,
          input: "text",
        }),
      );
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("invalid_request");
    } finally {
      h.cleanup();
    }
  });

  it("rejects a duration outside the allowed set", async () => {
    const h = install();
    try {
      const response = await createSession(
        jsonRequest("http://127.0.0.1:3000/api/sessions", "POST", {
          cardId: "webhook-delivery",
          level: "senior",
          durationMin: 12,
          input: "text",
        }),
      );
      expect(response.status).toBe(400);
    } finally {
      h.cleanup();
    }
  });

  it("requires a focus in drill mode and forbids one otherwise", async () => {
    const h = install();
    try {
      const missing = await createSession(
        jsonRequest("http://127.0.0.1:3000/api/sessions", "POST", {
          cardId: "webhook-delivery",
          level: "staff",
          mode: "drill",
          durationMin: 10,
          input: "text",
        }),
      );
      expect(missing.status).toBe(400);
      const extra = await createSession(
        jsonRequest("http://127.0.0.1:3000/api/sessions", "POST", {
          cardId: "webhook-delivery",
          level: "staff",
          mode: "interview",
          durationMin: 45,
          focus: "sizing",
          input: "text",
        }),
      );
      expect(extra.status).toBe(400);
      const ok = await createSession(
        jsonRequest("http://127.0.0.1:3000/api/sessions", "POST", {
          cardId: "webhook-delivery",
          level: "staff",
          mode: "drill",
          focus: "sizing",
          durationMin: 10,
          input: "text",
        }),
      );
      expect(ok.status).toBe(201);
      expect((await ok.json()).publicCard.id).toBe("webhook-delivery");
    } finally {
      h.cleanup();
    }
  });
});

describe("GET /api/sessions", () => {
  it("lists sessions with the card title and public fields", async () => {
    const h = install();
    try {
      await create();
      const response = listSessions();
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.sessions).toHaveLength(1);
      expect(body.sessions[0]).toMatchObject({
        cardTitle: content.cardsById.get("webhook-delivery")!.title,
        level: "senior",
        status: "active",
        overall: null,
      });
    } finally {
      h.cleanup();
    }
  });
});

describe("GET /api/sessions/:id", () => {
  it("requires clientId", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      const response = await getSession(
        new Request(`http://127.0.0.1:3000/api/sessions/${sessionId}`),
        params(sessionId),
      );
      expect(response.status).toBe(400);
      expect((await response.json()).message).toContain("clientId");
    } finally {
      h.cleanup();
    }
  });

  it("returns the state and events, with no hidden card fields", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      const response = await getSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}?clientId=${CLIENT}`,
        ),
        params(sessionId),
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.state.status).toBe("active");
      expect(body.events).toHaveLength(2);
      const text = JSON.stringify(body);
      expect(text).not.toContain("leakPhrases");
      expect(text).not.toContain("authorNotes");
      expect(text).not.toContain("constraints");
      expect(text).not.toContain("probes");
    } finally {
      h.cleanup();
    }
  });

  it("scrubs hidden content from rejected decisions until the session ends", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      await h.store.append(sessionId, {
        type: "decision_rejected",
        payload: {
          reasons: ["constraint:level:regions", "leak:idempotency key"],
          raw: { utterance: "secret hidden probe text" },
          attempt: 1,
          usage: { costUsd: 0 },
        },
        origin: "server",
      });
      const active = await getSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}?clientId=${CLIENT}`,
        ),
        params(sessionId),
      );
      const activeText = JSON.stringify(await active.json());
      expect(activeText).not.toContain("regions");
      expect(activeText).not.toContain("idempotency key");
      expect(activeText).not.toContain("secret hidden probe text");
      expect(activeText).toContain("constraint:level");
      expect(activeText).toContain("leak");

      const activeExport = await exportSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/export?format=json&clientId=${CLIENT}`,
        ),
        params(sessionId),
      );
      expect(activeExport.status).toBe(200);
      const activeExportText = await activeExport.text();
      expect(activeExportText).not.toContain("regions");
      expect(activeExportText).not.toContain("idempotency key");
      expect(activeExportText).not.toContain("secret hidden probe text");
      expect(activeExportText).toContain("leak");

      await h.store.append(sessionId, {
        type: "ended",
        payload: { reason: "candidate" },
        origin: "client",
      });
      const ended = await getSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}?clientId=${CLIENT}`,
        ),
        params(sessionId),
      );
      const endedText = JSON.stringify(await ended.json());
      expect(endedText).toContain("constraint:level:regions");
      expect(endedText).toContain("leak:idempotency key");
      expect(endedText).toContain("secret hidden probe text");

      const endedExport = await exportSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/export?format=json&clientId=${CLIENT}`,
        ),
        params(sessionId),
      );
      const endedExportText = await endedExport.text();
      expect(endedExportText).toContain("leak:idempotency key");
      expect(endedExportText).toContain("secret hidden probe text");
    } finally {
      h.cleanup();
    }
  });

  it("returns 404 for an unknown UUID session", async () => {
    const h = install();
    try {
      const id = "99999999-9999-4999-8999-999999999999";
      const response = await getSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${id}?clientId=${CLIENT}`,
        ),
        params(id),
      );
      expect(response.status).toBe(404);
    } finally {
      h.cleanup();
    }
  });

  it("returns 400 for a non-UUID id", async () => {
    const h = install();
    try {
      const response = await getSession(
        new Request(
          "http://127.0.0.1:3000/api/sessions/nope?clientId=" + CLIENT,
        ),
        params("nope"),
      );
      expect(response.status).toBe(400);
    } finally {
      h.cleanup();
    }
  });

  it("refuses a delete from a second client while the lease is fresh", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      await getSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}?clientId=${CLIENT}`,
        ),
        params(sessionId),
      );
      const file = join(h.dir, `${sessionId}.jsonl`);
      const blocked = await deleteSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}?clientId=${OTHER}`,
          { method: "DELETE" },
        ),
        params(sessionId),
      );
      expect(blocked.status).toBe(409);
      expect((await blocked.json()).error).toBe("session_open_elsewhere");
      expect(existsSync(file)).toBe(true);
      const ok = await deleteSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}?clientId=${CLIENT}`,
          { method: "DELETE" },
        ),
        params(sessionId),
      );
      expect(ok.status).toBe(204);
      expect(existsSync(file)).toBe(false);
    } finally {
      h.cleanup();
    }
  });

  it("returns 409 session_open_elsewhere while another client holds the lease", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      await getSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}?clientId=${CLIENT}`,
        ),
        params(sessionId),
      );
      const blocked = await getSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}?clientId=${OTHER}`,
        ),
        params(sessionId),
      );
      expect(blocked.status).toBe(409);
      expect((await blocked.json()).error).toBe("session_open_elsewhere");
      h.clock.advance(11_000);
      const takeover = await getSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}?clientId=${OTHER}`,
        ),
        params(sessionId),
      );
      expect(takeover.status).toBe(200);
    } finally {
      h.cleanup();
    }
  });
});

describe("POST /api/sessions/:id/events", () => {
  it("does not return a stored server event through a reused eventId", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      const rejectedId = "66666666-6666-4666-8666-666666666666";
      await h.store.append(sessionId, {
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
      const mismatch = await appendEvent(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/events`,
          "POST",
          {
            clientId: CLIENT,
            eventId: rejectedId,
            type: "provider_event",
            payload: { kind: "reconnect", detail: {} },
          },
        ),
        params(sessionId),
      );
      expect(mismatch.status).toBe(409);
      expect(await mismatch.text()).not.toContain("secret hidden probe text");

      const forged = await appendEvent(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/events`,
          "POST",
          {
            clientId: CLIENT,
            eventId: rejectedId,
            type: "decision_rejected",
            payload: {
              reasons: ["x"],
              raw: {},
              attempt: 1,
              usage: { costUsd: 0 },
            },
          },
        ),
        params(sessionId),
      );
      expect(forged.status).toBe(400);
      expect(await forged.text()).not.toContain("secret hidden probe text");
    } finally {
      h.cleanup();
    }
  });

  it("appends a client event and returns it", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      const version = h.store.state(sessionId).version;
      const eventId = "33333333-3333-4333-8333-333333333333";
      const response = await appendEvent(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/events`,
          "POST",
          {
            clientId: CLIENT,
            eventId,
            expectedVersion: version,
            type: "candidate_turn",
            payload: {
              text: "I would start with the API contract.",
              source: "text",
              startedAt: "2026-12-12T09:00:10.000Z",
              endedAt: "2026-12-12T09:00:10.000Z",
            },
          },
        ),
        params(sessionId),
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.event.eventId).toBe(eventId);
      expect(h.store.events(sessionId)).toHaveLength(3);
    } finally {
      h.cleanup();
    }
  });

  it("is idempotent for a duplicate eventId and writes one line", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      const eventId = "44444444-4444-4444-8444-444444444444";
      const request = () =>
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/events`,
          "POST",
          {
            clientId: CLIENT,
            eventId,
            expectedVersion: 2,
            type: "provider_event",
            payload: { kind: "reconnect", detail: {} },
          },
        );
      const first = await appendEvent(request(), params(sessionId));
      const second = await appendEvent(request(), params(sessionId));
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(
        h.store.events(sessionId).filter((e) => e.eventId === eventId),
      ).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  it("rejects a stale expectedVersion with 409 and the current version", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      const response = await appendEvent(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/events`,
          "POST",
          {
            clientId: CLIENT,
            eventId: "55555555-5555-4555-8555-555555555555",
            expectedVersion: 1,
            type: "provider_event",
            payload: { kind: "reconnect", detail: {} },
          },
        ),
        params(sessionId),
      );
      expect(response.status).toBe(409);
      const body = await response.json();
      expect(body.error).toBe("version_conflict");
      expect(body.currentVersion).toBe(2);
    } finally {
      h.cleanup();
    }
  });

  it("rejects a server-only event type", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      for (const type of ["interviewer_turn", "assessment_created"]) {
        const response = await appendEvent(
          jsonRequest(
            `http://127.0.0.1:3000/api/sessions/${sessionId}/events`,
            "POST",
            {
              clientId: CLIENT,
              eventId: "66666666-6666-4666-8666-666666666666",
              expectedVersion: 2,
              type,
              payload: {},
            },
          ),
          params(sessionId),
        );
        expect(response.status).toBe(400);
      }
    } finally {
      h.cleanup();
    }
  });

  it("rejects a client ended with a server-only reason", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      const response = await appendEvent(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/events`,
          "POST",
          {
            clientId: CLIENT,
            eventId: "77777777-7777-4777-8777-777777777777",
            expectedVersion: 2,
            type: "ended",
            payload: { reason: "time" },
          },
        ),
        params(sessionId),
      );
      expect(response.status).toBe(400);
    } finally {
      h.cleanup();
    }
  });
});

describe("POST /api/sessions/:id/turn", () => {
  it("runs the gate and returns the interviewer turn", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      await appendEvent(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/events`,
          "POST",
          {
            clientId: CLIENT,
            eventId: "88888888-8888-4888-8888-888888888888",
            expectedVersion: 2,
            type: "candidate_turn",
            payload: {
              text: "I would start with the outbox table.",
              source: "text",
              startedAt: "2026-12-12T09:00:10.000Z",
              endedAt: "2026-12-12T09:00:10.000Z",
            },
          },
        ),
        params(sessionId),
      );
      h.clock.advance(3000);
      const response = await turn(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/turn`,
          "POST",
          {
            clientId: CLIENT,
          },
        ),
        params(sessionId),
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.gate).toBe("turn");
      expect(body.interviewerTurn.type).toBe("interviewer_turn");
    } finally {
      h.cleanup();
    }
  });

  it("rejects a non-boolean flag and a missing clientId", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      const badFlag = await turn(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/turn`,
          "POST",
          {
            clientId: CLIENT,
            candidateSpeaking: "yes",
          },
        ),
        params(sessionId),
      );
      expect(badFlag.status).toBe(400);
      const noClient = await turn(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/turn`,
          "POST",
          {},
        ),
        params(sessionId),
      );
      expect(noClient.status).toBe(400);
    } finally {
      h.cleanup();
    }
  });
});

describe("DELETE /api/sessions/:id", () => {
  it("deletes the file and returns 204, then 404", async () => {
    const h = install();
    try {
      const { sessionId } = await create();
      const file = join(h.dir, `${sessionId}.jsonl`);
      expect(existsSync(file)).toBe(true);
      const response = await deleteSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}?clientId=${CLIENT}`,
          { method: "DELETE" },
        ),
        params(sessionId),
      );
      expect(response.status).toBe(204);
      expect(existsSync(file)).toBe(false);
      const again = await deleteSession(
        new Request(
          `http://127.0.0.1:3000/api/sessions/${sessionId}?clientId=${CLIENT}`,
          { method: "DELETE" },
        ),
        params(sessionId),
      );
      expect(again.status).toBe(404);
    } finally {
      h.cleanup();
    }
  });
});

describe("drill session validation", () => {
  function drillRequest(body: Record<string, unknown>): Request {
    return jsonRequest("http://127.0.0.1:3000/api/sessions", "POST", {
      cardId: "webhook-delivery",
      level: "senior",
      input: "text",
      clientId: CLIENT,
      ...body,
    });
  }

  it("rejects a drill without a focus", async () => {
    const h = install();
    try {
      const response = await createSession(
        drillRequest({ mode: "drill", durationMin: 10 }),
      );
      expect(response.status).toBe(400);
      const body = (await response.json()) as {
        error: string;
        message: string;
      };
      expect(body.error).toBe("invalid_request");
      expect(body.message).toContain("focus");
    } finally {
      h.cleanup();
    }
  });

  it("rejects a drill duration outside drill.durations", async () => {
    const h = install();
    try {
      const response = await createSession(
        drillRequest({ mode: "drill", focus: "sizing", durationMin: 45 }),
      );
      expect(response.status).toBe(400);
      const body = (await response.json()) as { message: string };
      expect(body.message).toContain("durationMin");
    } finally {
      h.cleanup();
    }
  });

  it("rejects a focus outside drill mode", async () => {
    const h = install();
    try {
      const response = await createSession(
        drillRequest({ mode: "interview", focus: "sizing", durationMin: 45 }),
      );
      expect(response.status).toBe(400);
      const body = (await response.json()) as { message: string };
      expect(body.message).toContain("focus is only allowed in drill mode");
    } finally {
      h.cleanup();
    }
  });

  it("starts a valid drill in its focus phase", async () => {
    const h = install();
    try {
      const response = await createSession(
        drillRequest({ mode: "drill", focus: "sizing", durationMin: 10 }),
      );
      expect(response.status).toBe(201);
      const body = (await response.json()) as { sessionId: string };
      const state = h.store.state(body.sessionId);
      expect(state.phase).toBe("estimation");
      expect(state.config.focus).toBe("sizing");
      expect(
        h.store
          .events(body.sessionId)
          .some((event) => event.type === "phase_changed"),
      ).toBe(true);
    } finally {
      h.cleanup();
    }
  });
});

describe("drill assessment", () => {
  it("scores exactly the focus dimension and communication", async () => {
    const h = install();
    try {
      const created = await createSession(
        jsonRequest("http://127.0.0.1:3000/api/sessions", "POST", {
          cardId: "webhook-delivery",
          level: "senior",
          durationMin: 10,
          input: "text",
          mode: "drill",
          focus: "sizing",
          clientId: CLIENT,
        }),
      );
      expect(created.status).toBe(201);
      const { sessionId } = (await created.json()) as { sessionId: string };

      await appendEvent(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/events`,
          "POST",
          {
            clientId: CLIENT,
            eventId: "77777777-7777-4777-8777-777777777777",
            type: "candidate_turn",
            payload: {
              text: "At 50 million events a day the peak is about 1200 per second.",
              source: "text",
              startedAt: h.clock.now().toISOString(),
              endedAt: h.clock.now().toISOString(),
            },
          },
        ),
        params(sessionId),
      );
      await appendEvent(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/events`,
          "POST",
          {
            clientId: CLIENT,
            eventId: "88888888-8888-4888-8888-888888888888",
            type: "ended",
            payload: { reason: "candidate" },
          },
        ),
        params(sessionId),
      );

      const response = await assess(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/assessment`,
          "POST",
          { clientId: CLIENT },
        ),
        params(sessionId),
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        assessment: {
          dimensions: { dimensionId: string }[];
          overall: number | null;
        };
      };
      expect(
        body.assessment.dimensions.map((d) => d.dimensionId).sort(),
      ).toEqual(["communication", "sizing"]);
      expect(body.assessment.overall).toBeNull();
    } finally {
      h.cleanup();
    }
  });
});

describe("card library", () => {
  it("starts a session on every card and validates every opening", async () => {
    const h = install();
    try {
      expect(content.cards).toHaveLength(12);
      for (const card of content.cards) {
        const response = await createSession(
          jsonRequest("http://127.0.0.1:3000/api/sessions", "POST", {
            cardId: card.id,
            level: "senior",
            durationMin: 45,
            input: "text",
            clientId: CLIENT,
          }),
        );
        expect({ card: card.id, status: response.status }).toEqual({
          card: card.id,
          status: 201,
        });
        const { sessionId } = (await response.json()) as { sessionId: string };
        const events = h.store.events(sessionId);
        const opening = events.find(
          (event) => event.type === "interviewer_turn",
        );
        expect({ card: card.id, opening: opening !== undefined }).toEqual({
          card: card.id,
          opening: true,
        });
        if (!opening) continue;
        const result = validateDecision({
          raw: opening.payload.decision,
          state: h.store.state(sessionId),
          card,
          policy: content.policy,
          events,
          gate: "turn",
        });
        expect({ card: card.id, ok: result.ok }).toEqual({
          card: card.id,
          ok: true,
        });
      }
    } finally {
      h.cleanup();
    }
  });
});
