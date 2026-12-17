/**
 * Evaluator call and storage (SPEC §8). One structured call, evidence checked,
 * one retry when anything is dropped or the dimensions are wrong, then an
 * `assessment_created` event. Idempotent: an ended session with a stored
 * assessment returns it without a model call.
 */
import { costOf } from "./budget";
import type { ContentBundle } from "./content";
import { graphToText } from "./graph";
import type { LedgerStore } from "./store";
import {
  AssessmentSchemaError,
  validateAssessment,
  type RawAssessment,
} from "./evaluate";
import type {
  Assessment,
  ChatMessage,
  SessionEvent,
  SessionState,
  TextModel,
  Usage,
} from "./types";

export class AssessmentError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AssessmentError";
  }
}

const RUBRIC_SCHEMA = (
  dimensionIds: readonly string[],
): Record<string, unknown> => ({
  type: "object",
  additionalProperties: false,
  required: ["dimensions", "contradictions", "summary"],
  properties: {
    dimensions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["dimensionId", "score", "evidence", "rationale", "drill"],
        properties: {
          dimensionId: { type: "string", enum: [...dimensionIds] },
          score: {
            anyOf: [
              { type: "integer", minimum: 0, maximum: 4 },
              { type: "null" },
            ],
          },
          evidence: {
            type: "array",
            items: {
              anyOf: [
                {
                  type: "object",
                  additionalProperties: false,
                  required: ["eventId", "quote"],
                  properties: {
                    eventId: { type: "string" },
                    quote: { type: "string" },
                  },
                },
                {
                  type: "object",
                  additionalProperties: false,
                  required: ["eventId", "node"],
                  properties: {
                    eventId: { type: "string" },
                    node: { type: "string" },
                  },
                },
                {
                  type: "object",
                  additionalProperties: false,
                  required: ["eventId", "edge"],
                  properties: {
                    eventId: { type: "string" },
                    edge: {
                      type: "object",
                      additionalProperties: false,
                      required: ["from", "to"],
                      properties: {
                        from: { type: "string" },
                        to: { type: "string" },
                      },
                    },
                  },
                },
              ],
            },
          },
          rationale: { type: "string" },
          drill: { type: "string" },
        },
      },
    },
    contradictions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["eventIds", "repaired"],
        properties: {
          eventIds: { type: "array", items: { type: "string" } },
          repaired: { type: "boolean" },
        },
      },
    },
    summary: { type: "string" },
  },
});

function transcriptLines(events: readonly SessionEvent[]): string {
  const lines: string[] = [];
  for (const event of events) {
    if (event.type === "candidate_turn") {
      lines.push(`[${event.eventId}] candidate: ${event.payload.text}`);
    } else if (event.type === "interviewer_turn") {
      const decision = event.payload.decision;
      const revealed =
        decision.revealConstraintIds.length > 0
          ? ` revealed=${decision.revealConstraintIds.join(",")}`
          : "";
      lines.push(
        `[${event.eventId}] interviewer ${decision.action}${revealed}: ${decision.utterance}`,
      );
    } else if (event.type === "hint_given") {
      lines.push(
        `[${event.eventId}] hint ${String(event.payload.level)}: ${event.payload.text}`,
      );
    }
  }
  return lines.join("\n");
}

function diagramLines(events: readonly SessionEvent[]): string {
  return events
    .flatMap((event) =>
      event.type === "diagram_revision"
        ? [`[${event.eventId}]\n${graphToText(event.payload.graph)}`]
        : [],
    )
    .join("\n\n");
}

/** Builds the evaluator messages; content data stays inside tagged sections. */
export function buildEvaluatorMessages(input: {
  content: ContentBundle;
  state: SessionState;
  events: readonly SessionEvent[];
  rejections?: readonly string[];
}): ChatMessage[] {
  const card = input.content.cardsById.get(input.state.config.cardId);
  if (!card) {
    throw new AssessmentError(500, "content_error", "The card is missing");
  }
  const ledger = {
    assumptions: input.state.assumptions.map((a) => ({
      text: a.text,
      eventIds: a.eventIds,
    })),
    contradictions: input.state.contradictions.map((c) => ({
      text: c.text,
      eventIds: c.eventIds,
      repaired: c.repaired,
    })),
  };
  const body = [
    `<state>${JSON.stringify({
      sessionId: input.state.sessionId,
      level: input.state.config.level,
      mode: input.state.config.mode,
      focus: input.state.config.focus ?? null,
      durationMin: input.state.config.durationMin,
      phase: input.state.phase,
    })}</state>`,
    `<card>${JSON.stringify(card)}</card>`,
    `<rubric>${JSON.stringify(input.content.rubric)}</rubric>`,
    `<transcript>\n${transcriptLines(input.events)}\n</transcript>`,
    `<diagrams>\n${diagramLines(input.events)}\n</diagrams>`,
    `<ledger>${JSON.stringify(ledger)}</ledger>`,
  ];
  if (input.rejections && input.rejections.length > 0) {
    body.push(
      `<rejections>${input.rejections.join("\n")}</rejections>`,
      "The previous assessment was rejected. Reply with a corrected assessment.",
    );
  }
  return [
    { role: "system", content: input.content.evaluatorPrompt },
    { role: "user", content: body.join("\n\n") },
  ];
}

export interface AssessDeps {
  content: ContentBundle;
  store: LedgerStore;
  evaluator: TextModel;
  model: string;
}

export interface AssessResult {
  assessment: Assessment;
  stored: boolean;
  usage: Usage;
}

function mergeUsage(total: Usage, next: Usage): Usage {
  return {
    inputTokens: (total.inputTokens ?? 0) + (next.inputTokens ?? 0),
    outputTokens: (total.outputTokens ?? 0) + (next.outputTokens ?? 0),
    cachedInputTokens:
      (total.cachedInputTokens ?? 0) + (next.cachedInputTokens ?? 0),
    costUsd: total.costUsd + next.costUsd,
  };
}

function priced(usage: Usage, model: string, content: ContentBundle): Usage {
  const hasTokens =
    (usage.inputTokens ?? 0) > 0 || (usage.outputTokens ?? 0) > 0;
  if (usage.costUsd > 0 || !hasTokens) return usage;
  return {
    ...usage,
    costUsd: costOf(
      {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      },
      model,
      content.pricing,
    ),
  };
}

const assessmentLocks = new WeakMap<object, Map<string, Promise<void>>>();

/** One evaluator run per session at a time, across concurrent requests. */
function withAssessmentLock<T>(
  store: object,
  sessionId: string,
  fn: () => Promise<T>,
): Promise<T> {
  let locks = assessmentLocks.get(store);
  if (!locks) {
    locks = new Map<string, Promise<void>>();
    assessmentLocks.set(store, locks);
  }
  const previous = locks.get(sessionId) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  locks.set(
    sessionId,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

/**
 * Runs (or returns) the assessment for an ended session. Throws
 * `AssessmentError` with a SPEC §13-style status for bad states.
 */
export async function assessSession(
  deps: AssessDeps,
  sessionId: string,
  clientId: string,
): Promise<AssessResult> {
  await deps.store.beginRequest(sessionId, clientId);
  // Serialize check -> evaluate -> append so concurrent requests pay once; the
  // waiter re-reads state and returns the stored assessment (SPEC §8.1).
  return withAssessmentLock(deps.store, sessionId, () =>
    assessLocked(deps, sessionId),
  );
}

async function assessLocked(
  deps: AssessDeps,
  sessionId: string,
): Promise<AssessResult> {
  const state = deps.store.state(sessionId);
  if (state.assessment) {
    return {
      assessment: state.assessment,
      stored: true,
      usage: { costUsd: 0 },
    };
  }
  if (state.status !== "ended") {
    throw new AssessmentError(
      409,
      "session_active",
      "The assessment runs after the session ends",
    );
  }
  const events = deps.store.events(sessionId);
  const rubricIds = deps.content.rubric.dimensions.map(
    (dimension) => dimension.id,
  );
  const expectedDimensionIds =
    state.config.mode === "drill" && state.config.focus
      ? [state.config.focus, "communication"].filter((id) =>
          rubricIds.includes(id),
        )
      : rubricIds;
  const schema = RUBRIC_SCHEMA(expectedDimensionIds);

  let usage: Usage = { costUsd: 0 };
  const call = async (rejections: string[]): Promise<RawAssessment> => {
    const result = await deps.evaluator.generateObject({
      schema,
      schemaName: "assessment",
      messages: buildEvaluatorMessages({
        content: deps.content,
        state,
        events,
        rejections,
      }),
      maxOutputTokens: 3000,
      timeoutMs: deps.content.policy.brainTimeoutS * 1000,
    });
    usage = mergeUsage(usage, priced(result.usage, deps.model, deps.content));
    return result.object as RawAssessment;
  };

  const validate = (raw: unknown) =>
    validateAssessment({
      raw,
      rubric: deps.content.rubric,
      policy: deps.content.policy,
      events,
      model: deps.model,
      rubricVersion: deps.content.rubric.version,
      calibrated: deps.content.rubric.calibrated,
      ...(state.config.mode === "drill" ? { expectedDimensionIds } : {}),
    });

  const raw = await call([]);
  let validated: ReturnType<typeof validate> | null = null;
  let retryReasons: string[] | null = null;
  try {
    const first = validate(raw);
    if (first.droppedCount > 0) retryReasons = first.reasons;
    validated = first;
  } catch (error) {
    if (!(error instanceof AssessmentSchemaError)) throw error;
    retryReasons = error.reasons;
  }

  // One retry allowance total (SPEC §8.2): a schema/dimension failure and an
  // evidence-drop failure share the same retry, never a second or third call.
  if (retryReasons !== null) {
    const retry = await call(retryReasons);
    try {
      validated = validate(retry);
    } catch (error) {
      if (!(error instanceof AssessmentSchemaError)) throw error;
      if (validated === null) throw error;
      // Keep the first, already-validated assessment when the retry is worse.
    }
  }
  if (validated === null) {
    throw new AssessmentError(
      500,
      "internal_error",
      "Assessment not validated",
    );
  }

  const event = await deps.store.append(sessionId, {
    type: "assessment_created",
    payload: { assessment: validated.assessment, usage },
    origin: "server",
  });
  if (event.type !== "assessment_created") {
    throw new AssessmentError(500, "internal_error", "Assessment not stored");
  }
  return { assessment: event.payload.assessment, stored: false, usage };
}
