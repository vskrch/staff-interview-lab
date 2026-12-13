/** @jest-environment node */
/**
 * PLAN T7b: with 10,000 events in memory, the /turn handler's p95 stays under
 * 50 ms. The ledger is written directly so the test measures the handler, not
 * 10,000 fs appends.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setRuntimeForTests, type Runtime } from "@/lib/api/runtime";
import { POST as createSession } from "@/app/api/sessions/route";
import { POST as turn } from "@/app/api/sessions/[id]/turn/route";
import { loadContent } from "@/lib/interview/content";
import { createMockEvaluator } from "@/lib/providers/mock-evaluator";
import { createEngine } from "@/lib/interview/engine";
import { serializeEvent } from "@/lib/interview/events";
import { FakeClock, LedgerStore } from "@/lib/interview/store";
import type { SessionEvent, TextModel, Usage } from "@/lib/interview/types";

const content = loadContent();
const CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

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

function candidateId(messages: { content: string }[]): string {
  const text = messages.map((message) => message.content).join("\n");
  return /\[([0-9a-f-]{36})\] candidate:/.exec(text)?.[1] ?? "";
}

const brain: TextModel = {
  name: "perf-mock",
  generateObject: ({ messages }): Promise<{ object: unknown; usage: Usage }> =>
    Promise.resolve({
      object: {
        action: "probe",
        utterance: "What breaks first under peak load?",
        revealConstraintIds: [],
        evidenceEventIds: [candidateId(messages)],
        rationaleCode: "failure_mode",
      },
      usage: { costUsd: 0 },
    }),
};

describe("/turn p95 with 10,000 events", () => {
  it("answers under 50 ms at p95", async () => {
    const dir = mkdtempSync(join(tmpdir(), "turn-perf-"));
    const clock = new FakeClock("2026-12-12T09:00:00.000Z");
    const first = new LedgerStore({
      dir,
      clock,
      leaseS: 10,
      recoveryPauseS: 30,
    });
    try {
      setRuntimeForTests({
        content,
        store: first,
        engine: createEngine({
          content,
          store: first,
          brain,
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
      });
      const created = await createSession(
        jsonRequest("http://127.0.0.1:3000/api/sessions", {
          cardId: "webhook-delivery",
          level: "staff",
          durationMin: 45,
          input: "text",
          clientId: CLIENT,
        }),
      );
      expect(created.status).toBe(201);
      const { sessionId } = (await created.json()) as { sessionId: string };

      const file = join(dir, `${sessionId}.jsonl`);
      const start = clock.now().getTime();
      const filler: string[] = [];
      for (let index = 3; index <= 10_000; index += 1) {
        const event: SessionEvent = {
          v: 1,
          eventId: randomUUID(),
          sessionId,
          sequence: index,
          serverTime: new Date(start + index).toISOString(),
          type: "provider_event",
          payload: { kind: "latency", detail: {} },
        };
        filler.push(serializeEvent(event));
      }
      writeFileSync(
        file,
        `${readFileSync(file, "utf8")}${filler.join("\n")}\n`,
      );

      const store = new LedgerStore({
        dir,
        clock,
        leaseS: 10,
        recoveryPauseS: 30,
      });
      expect(store.get(sessionId).events).toHaveLength(10_000);

      await store.append(sessionId, {
        type: "candidate_turn",
        payload: {
          text: "I would start with one queue per tenant.",
          source: "text",
          startedAt: clock.now().toISOString(),
          endedAt: clock.now().toISOString(),
        },
        origin: "client",
        eventId: randomUUID(),
      });

      const runtime: Runtime = {
        content,
        store,
        engine: createEngine({
          content,
          store,
          brain,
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

      const latencies: number[] = [];
      for (let index = 0; index < 25; index += 1) {
        const started = performance.now();
        const response = await turn(
          jsonRequest(`http://127.0.0.1:3000/api/sessions/${sessionId}/turn`, {
            clientId: CLIENT,
            explicitRequest: true,
          }),
          params(sessionId),
        );
        latencies.push(performance.now() - started);
        expect(response.status).toBe(200);
      }

      const sorted = [...latencies].sort((a, b) => a - b);
      const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Infinity;
      expect(p95).toBeLessThan(50);
    } finally {
      setRuntimeForTests(null);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
