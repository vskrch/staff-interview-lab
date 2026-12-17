/**
 * Scripted-session runner (TESTING §4). Drives the real `/api/sessions`,
 * `/api/sessions/:id/events` and `/api/sessions/:id/turn` handlers with a fake
 * clock and a queued TextModel, so every case exercises the production path.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { POST as createSessionRoute } from "@/app/api/sessions/route";
import { POST as appendEventRoute } from "@/app/api/sessions/[id]/events/route";
import { POST as turnRoute } from "@/app/api/sessions/[id]/turn/route";
import { POST as hintRoute } from "@/app/api/sessions/[id]/hint/route";
import { setRuntimeForTests, type Runtime } from "@/lib/api/runtime";
import { loadContent } from "@/lib/interview/content";
import { createEngine } from "@/lib/interview/engine";
import { createMockEvaluator } from "@/lib/providers/mock-evaluator";
import { extractGraph, type GraphElement } from "@/lib/interview/graph";
import { FakeClock, LedgerStore } from "@/lib/interview/store";
import type {
  ChatMessage,
  SessionEvent,
  TextModel,
  Usage,
} from "@/lib/interview/types";

export interface DiagramOp {
  op: "addNode" | "renameNode" | "deleteNode" | "addEdge" | "removeEdge";
  id: string;
  label?: string;
  from?: string;
  to?: string;
}

export interface ScriptedExpectation {
  gate?: "turn" | "checkin" | "hold";
  interviewer?: boolean;
  rejected?: string[];
  stale?: boolean;
  brainCalls?: number;
}

export interface ScriptedStep {
  at?: string;
  advance?: string;
  candidate?: string;
  speech?: { from: string; to: string };
  diagram?: DiagramOp[];
  providerEvent?: { kind: string; detail: Record<string, unknown> };
  pause?: "candidate" | "recovery";
  resume?: boolean;
  /** Guided mode: request a hint. `eventId` lets a case repeat a request. */
  hint?: { eventId?: string };
  /** The candidate ends the session (reason `candidate`). */
  end?: boolean;
  turn?: {
    candidateSpeaking?: boolean;
    interviewerSpeaking?: boolean;
    explicitRequest?: boolean;
  };
  mock?: unknown;
  expect?: ScriptedExpectation;
}

export interface ScriptedCase {
  id: string;
  card: string;
  level: "senior" | "staff";
  durationMin: number;
  mode?: "interview" | "guided" | "drill";
  focus?: "sizing" | "api_data" | "reliability" | "tradeoffs";
  steps: ScriptedStep[];
  end?: {
    counts?: Record<string, number>;
    ended?: "time" | "candidate" | "budget";
    state?: Record<string, unknown>;
    /** Expected `hint_given` levels, in append order. */
    hintLevels?: number[];
  };
}

export interface StepResult {
  gate?: "turn" | "checkin" | "hold";
  interviewerTurn: SessionEvent | null;
  stale: boolean;
  newEvents: SessionEvent[];
  /** Brain calls made up to and including this turn. */
  brainCalls: number;
  /** Expectations of the turn plus any retry-only steps folded into it. */
  expectations: ScriptedExpectation[];
}

export interface CaseResult {
  results: StepResult[];
  events: SessionEvent[];
  hints: SessionEvent[];
  state: Record<string, unknown>;
  context: ChatMessage[] | null;
  brainCalls: number;
}

const content = loadContent();
const START = Date.parse("2026-12-12T09:00:00.000Z");
const CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

interface Call {
  messages: ChatMessage[];
}

class QueuedBrain implements TextModel {
  readonly name = "scripted";
  readonly calls: Call[] = [];
  private readonly queue: unknown[] = [];

  push(decision: unknown): void {
    this.queue.push(decision);
  }

  generateObject(input: {
    messages: ChatMessage[];
    timeoutMs: number;
  }): Promise<{ object: unknown; usage: Usage }> {
    this.calls.push({ messages: input.messages.map((m) => ({ ...m })) });
    if (this.queue.length === 0) {
      return Promise.reject(new Error("Scripted brain ran out of decisions."));
    }
    return Promise.resolve({
      object: this.queue.shift(),
      usage: { costUsd: 0 },
    });
  }
}

function jsonRequest(url: string, method: string, body: unknown): Request {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function params(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

export function parseClock(value: string): number {
  const [minutes = "0", seconds = "0"] = value.split(":");
  return (Number(minutes) * 60 + Number(seconds)) * 1000;
}

function macroValue(value: unknown, events: readonly SessionEvent[]): unknown {
  if (typeof value === "string") {
    if (value === "$lastCandidate") {
      const last = [...events]
        .reverse()
        .find((event) => event.type === "candidate_turn");
      if (!last) throw new Error("$lastCandidate used with no candidate turn");
      return last.eventId;
    }
    if (value.startsWith("$event:")) {
      const sequence = Number(value.slice("$event:".length));
      const event = events.find((candidate) => candidate.sequence === sequence);
      if (!event) throw new Error(`No event at sequence ${String(sequence)}`);
      return event.eventId;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => macroValue(item, events));
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        macroValue(item, events),
      ]),
    );
  }
  return value;
}

function applyDiagramOps(
  scene: readonly GraphElement[],
  ops: readonly DiagramOp[],
): GraphElement[] {
  let next = scene.map((element) => ({ ...element }));
  for (const op of ops) {
    switch (op.op) {
      case "addNode": {
        next.push(
          { id: op.id, type: "rectangle" },
          {
            id: `text-${op.id}`,
            type: "text",
            text: op.label ?? "",
            containerId: op.id,
          },
        );
        break;
      }
      case "renameNode": {
        next = next.map((element) =>
          element.type === "text" && element.containerId === op.id
            ? { ...element, text: op.label ?? "" }
            : element,
        );
        break;
      }
      case "deleteNode": {
        next = next.map((element) =>
          element.id === op.id || element.containerId === op.id
            ? { ...element, isDeleted: true }
            : element,
        );
        break;
      }
      case "addEdge": {
        if (!op.from || !op.to) {
          throw new Error(`addEdge ${op.id} needs from and to`);
        }
        next.push({
          id: op.id,
          type: "arrow",
          startBinding: { elementId: op.from },
          endBinding: { elementId: op.to },
          startArrowhead: null,
          endArrowhead: "arrow",
        });
        break;
      }
      case "removeEdge": {
        next = next.map((element) =>
          element.id === op.id ? { ...element, isDeleted: true } : element,
        );
        break;
      }
    }
  }
  return next;
}

/** Retry decisions may follow their turn as mock-only steps (TESTING §4). */
function attachRetries(
  steps: readonly ScriptedStep[],
  index: number,
): { mocks: unknown[]; expectations: ScriptedExpectation[]; consumed: number } {
  const mocks: unknown[] = [];
  const expectations: ScriptedExpectation[] = [];
  const first = steps[index];
  if (first?.mock !== undefined) mocks.push(first.mock);
  if (first?.expect) expectations.push(first.expect);
  let consumed = 1;
  for (let next = index + 1; next < steps.length; next += 1) {
    const step = steps[next];
    if (!step) break;
    if (step.turn !== undefined || step.mock === undefined) break;
    mocks.push(step.mock);
    if (step.expect) expectations.push(step.expect);
    consumed += 1;
  }
  return { mocks, expectations, consumed };
}

export function loadCases(): ScriptedCase[] {
  return readdirSync(__dirname)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map(
      (file) =>
        JSON.parse(readFileSync(join(__dirname, file), "utf8")) as ScriptedCase,
    );
}

export async function runScriptedCase(
  testCase: ScriptedCase,
): Promise<CaseResult> {
  const dir = mkdtempSync(join(tmpdir(), "scripted-"));
  const clock = new FakeClock(new Date(START));
  const store = new LedgerStore({
    dir,
    clock,
    leaseS: 10,
    recoveryPauseS: 1e9,
  });
  const brain = new QueuedBrain();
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

  const created = await createSessionRoute(
    jsonRequest("http://127.0.0.1:3000/api/sessions", "POST", {
      cardId: testCase.card,
      level: testCase.level,
      durationMin: testCase.durationMin,
      input: "text",
      mode: testCase.mode ?? "interview",
      focus: testCase.focus,
      clientId: CLIENT,
    }),
  );
  if (created.status !== 201) {
    throw new Error(
      `createSession ${testCase.id} failed: ${String(created.status)} ${await created.text()}`,
    );
  }
  const { sessionId } = (await created.json()) as { sessionId: string };

  const results: StepResult[] = [];
  const hints: SessionEvent[] = [];
  let scene: GraphElement[] = [];
  let clientSeq = 0;
  let speechUntil = 0;

  async function append(
    type: string,
    payload: Record<string, unknown>,
  ): Promise<SessionEvent> {
    const response = await appendEventRoute(
      jsonRequest(
        `http://127.0.0.1:3000/api/sessions/${sessionId}/events`,
        "POST",
        { clientId: CLIENT, eventId: randomUUID(), type, payload },
      ),
      params(sessionId),
    );
    if (response.status !== 201 && response.status !== 200) {
      throw new Error(
        `append ${type} in ${testCase.id} failed: ${String(response.status)} ${await response.text()}`,
      );
    }
    const body = (await response.json()) as { event: SessionEvent };
    return body.event;
  }

  for (let index = 0; index < testCase.steps.length; index += 1) {
    const step = testCase.steps[index];
    if (!step) continue;
    if (step.at) clock.set(new Date(START + parseClock(step.at)));
    if (step.advance) clock.advance(parseClock(step.advance));
    if (step.speech) {
      speechUntil = START + parseClock(step.speech.to);
      clock.set(new Date(START + parseClock(step.speech.from)));
    }
    if (step.pause) {
      await append("paused", { reason: step.pause });
    }
    if (step.resume) await append("resumed", {});
    if (step.candidate) {
      const at = clock.now().toISOString();
      await append("candidate_turn", {
        text: step.candidate,
        source: "text",
        startedAt: at,
        endedAt: at,
      });
    }
    if (step.providerEvent) {
      await append("provider_event", step.providerEvent);
    }
    if (step.end) await append("ended", { reason: "candidate" });
    if (step.hint) {
      const response = await hintRoute(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/hint`,
          "POST",
          { eventId: step.hint.eventId ?? randomUUID(), clientId: CLIENT },
        ),
        params(sessionId),
      );
      if (response.status !== 200) {
        throw new Error(
          `hint in ${testCase.id} failed: ${String(response.status)} ${await response.text()}`,
        );
      }
      const body = (await response.json()) as { event: SessionEvent };
      hints.push(body.event);
    }
    if (step.diagram) {
      scene = applyDiagramOps(scene, step.diagram);
      clientSeq += 1;
      await append("diagram_revision", {
        clientSeq,
        scene,
        graph: extractGraph(scene),
      });
    }
    if (step.turn) {
      const retries = attachRetries(testCase.steps, index);
      for (const mock of retries.mocks) {
        brain.push(macroValue(mock, store.events(sessionId)));
      }
      const before = store.events(sessionId).length;
      const response = await turnRoute(
        jsonRequest(
          `http://127.0.0.1:3000/api/sessions/${sessionId}/turn`,
          "POST",
          {
            clientId: CLIENT,
            ...step.turn,
            candidateSpeaking:
              step.turn.candidateSpeaking === true ||
              clock.now().getTime() < speechUntil,
          },
        ),
        params(sessionId),
      );
      if (response.status !== 200) {
        throw new Error(
          `turn in ${testCase.id} failed: ${String(response.status)} ${await response.text()}`,
        );
      }
      const body = (await response.json()) as {
        gate: "turn" | "checkin" | "hold";
        interviewerTurn: SessionEvent | null;
        stale: boolean;
      };
      results.push({
        gate: body.gate,
        interviewerTurn: body.interviewerTurn,
        stale: body.stale,
        newEvents: store.events(sessionId).slice(before),
        brainCalls: brain.calls.length,
        expectations: retries.expectations,
      });
      index += retries.consumed - 1;
    } else if (step.mock !== undefined) {
      brain.push(macroValue(step.mock, store.events(sessionId)));
    }
  }

  const finalEvents = store.events(sessionId);
  const finalState = store.get(sessionId).state as unknown as Record<
    string,
    unknown
  >;
  const lastCall = brain.calls.at(-1) ?? null;
  const result: CaseResult = {
    results,
    events: finalEvents,
    hints,
    state: finalState,
    context: lastCall ? lastCall.messages : null,
    brainCalls: brain.calls.length,
  };
  setRuntimeForTests(null);
  rmSync(dir, { recursive: true, force: true });
  return result;
}

export function countEvents(
  events: readonly SessionEvent[],
  type: SessionEvent["type"],
): number {
  return events.filter((event) => event.type === type).length;
}
