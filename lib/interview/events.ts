/** Event schemas and the upcast step for the session ledger (SPEC §5). */
import { z } from "zod";
import {
  DRILL_FOCI,
  LEVELS,
  PHASES,
  SESSION_MODES,
  type EventPayloadMap,
  type EventType,
  type Phase,
  type SessionEvent,
} from "./types";

export const CURRENT_EVENT_VERSION = 1;

export const usageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative().optional(),
    outputTokens: z.number().int().nonnegative().optional(),
    cachedInputTokens: z.number().int().nonnegative().optional(),
    audioSeconds: z.number().nonnegative().optional(),
    costUsd: z.number().nonnegative(),
  })
  .strict();
export type UsageInput = z.infer<typeof usageSchema>;

const contentRefSchema = z
  .object({ version: z.string().min(1), hash: z.string().min(1) })
  .strict();

export const sessionConfigSchema = z
  .object({
    sessionId: z.string().uuid(),
    cardId: z.string().min(1),
    cardVersion: z.number().int().positive(),
    level: z.enum(LEVELS),
    mode: z.enum(SESSION_MODES),
    focus: z.enum(DRILL_FOCI).optional(),
    input: z.enum(["text", "voice"]),
    durationMin: z.number().int().positive(),
    content: z
      .object({
        interviewerPrompt: contentRefSchema,
        evaluatorPrompt: contentRefSchema,
        rubric: contentRefSchema,
        policy: contentRefSchema,
      })
      .strict(),
  })
  .strict();

export const ledgerOpSchema = z
  .object({
    op: z.enum(["assume", "retract", "contradiction", "repair"]),
    text: z.string().min(1),
    eventIds: z.array(z.string().uuid()).min(1),
  })
  .strict();

export const decisionSchema = z
  .object({
    action: z.enum(["wait", "answer", "clarify", "probe", "transition"]),
    utterance: z.string(),
    revealConstraintIds: z.array(z.string()),
    phase: z.enum(PHASES).optional(),
    evidenceEventIds: z.array(z.string()),
    rationaleCode: z.enum([
      "requirement_gap",
      "ambiguity",
      "capacity",
      "api_contract",
      "data_model",
      "consistency",
      "failure_mode",
      "overload",
      "isolation",
      "security",
      "operations",
      "cost",
      "migration",
      "contradiction",
      "overclaim",
      "self_correction",
      "answer_constraint",
      "time_management",
      "silence_checkin",
    ]),
    ledger: z.array(ledgerOpSchema).optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (d.action === "wait" && d.utterance.trim() !== "") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["utterance"],
        message: "wait requires an empty utterance",
      });
    }
    if (d.action !== "wait" && d.utterance.trim() === "") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["utterance"],
        message: "utterance is required",
      });
    }
    if (d.action === "transition" && d.phase === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["phase"],
        message: "phase is required for transition",
      });
    }
    if (d.action !== "transition" && d.phase !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["phase"],
        message: "phase is only allowed for transition",
      });
    }
    if (d.action !== "wait" && d.evidenceEventIds.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["evidenceEventIds"],
        message: "evidenceEventIds is required",
      });
    }
  });
export type DecisionInput = z.infer<typeof decisionSchema>;

export const graphSchema = z
  .object({
    nodes: z.array(
      z.object({ id: z.string(), label: z.string().nullable() }).strict(),
    ),
    edges: z.array(
      z
        .object({
          from: z.string(),
          to: z.string(),
          direction: z.enum(["forward", "backward", "both", "none"]),
          label: z.string().nullable(),
        })
        .strict(),
    ),
    unknowns: z.array(
      z
        .object({
          kind: z.enum(["arrow", "node", "text", "frame", "group"]),
          id: z.string(),
          detail: z.string(),
        })
        .strict(),
    ),
  })
  .strict();

const evidenceSchema = z.union([
  z.object({ eventId: z.string(), quote: z.string() }).strict(),
  z.object({ eventId: z.string(), node: z.string() }).strict(),
  z
    .object({
      eventId: z.string(),
      edge: z.object({ from: z.string(), to: z.string() }).strict(),
    })
    .strict(),
]);

const dimensionResultSchema = z
  .object({
    dimensionId: z.string().min(1),
    score: z.union([
      z.literal(0),
      z.literal(1),
      z.literal(2),
      z.literal(3),
      z.literal(4),
      z.null(),
    ]),
    evidence: z.array(evidenceSchema),
    rationale: z.string(),
    drill: z.string(),
  })
  .strict();

export const assessmentSchema = z
  .object({
    dimensions: z.array(dimensionResultSchema),
    contradictions: z.array(
      z
        .object({ eventIds: z.array(z.string()), repaired: z.boolean() })
        .strict(),
    ),
    summary: z.string(),
    coveragePct: z.number(),
    overall: z.number().nullable(),
    droppedCount: z.number().int().nonnegative(),
    rubricVersion: z.string(),
    calibrated: z.boolean(),
    model: z.string(),
  })
  .strict();

const noPayload = z.object({}).strict();

const providerDetail = z.record(z.string(), z.unknown());

export const payloadSchemas = {
  session_started: sessionConfigSchema,
  candidate_turn: z
    .object({
      text: z.string().min(1),
      source: z.enum(["text", "voice"]),
      startedAt: z.string().datetime(),
      endedAt: z.string().datetime(),
    })
    .strict(),
  interviewer_turn: z
    .object({
      decision: decisionSchema,
      basedOnVersion: z.number().int().nonnegative(),
      usage: usageSchema,
    })
    .strict(),
  decision_rejected: z
    .object({
      reasons: z.array(z.string()).min(1),
      raw: z.unknown(),
      attempt: z.number().int().min(1).max(2),
      usage: usageSchema,
    })
    .strict(),
  diagram_revision: z
    .object({
      clientSeq: z.number().int().nonnegative(),
      scene: z.array(z.unknown()),
      graph: graphSchema,
    })
    .strict(),
  assumption_recorded: z
    .object({ text: z.string().min(1), eventIds: z.array(z.string().uuid()) })
    .strict(),
  assumption_retracted: z
    .object({ text: z.string().min(1), eventIds: z.array(z.string().uuid()) })
    .strict(),
  contradiction_flagged: z
    .object({ text: z.string().min(1), eventIds: z.array(z.string().uuid()) })
    .strict(),
  contradiction_repaired: z
    .object({ text: z.string().min(1), eventIds: z.array(z.string().uuid()) })
    .strict(),
  phase_changed: z
    .object({
      from: z.enum(PHASES),
      to: z.enum(PHASES),
      reason: z.enum(["decision", "time"]),
    })
    .strict(),
  paused: z
    .object({
      reason: z.enum(["candidate", "recovery"]),
      effectiveAt: z.string().datetime().optional(),
    })
    .strict(),
  resumed: noPayload,
  provider_event: z
    .object({
      kind: z.enum([
        "error",
        "reconnect",
        "fallback_to_text",
        "interrupted",
        "speech_deviation",
        "latency",
        "usage",
      ]),
      detail: providerDetail,
      usage: usageSchema.optional(),
    })
    .strict(),
  ended: z.object({ reason: z.enum(["time", "candidate", "budget"]) }).strict(),
  assessment_created: z
    .object({ assessment: assessmentSchema, usage: usageSchema })
    .strict(),
  hint_given: z
    .object({
      phase: z.enum(PHASES),
      level: z.number().int().min(1).max(4),
      text: z.string().min(1),
    })
    .strict(),
} as unknown as { [K in EventType]: z.ZodType<EventPayloadMap[K]> };

export const CLIENT_EVENT_TYPES = [
  "candidate_turn",
  "diagram_revision",
  "paused",
  "resumed",
  "provider_event",
  "ended",
] as const satisfies readonly EventType[];
export type ClientEventType = (typeof CLIENT_EVENT_TYPES)[number];

export const SERVER_EVENT_TYPES = [
  "session_started",
  "interviewer_turn",
  "decision_rejected",
  "assumption_recorded",
  "assumption_retracted",
  "contradiction_flagged",
  "contradiction_repaired",
  "phase_changed",
  "assessment_created",
  "hint_given",
] as const satisfies readonly EventType[];

export function isClientEventType(value: string): value is ClientEventType {
  return (CLIENT_EVENT_TYPES as readonly string[]).includes(value);
}

/**
 * Upcast older payload shapes to the current version. The stored line is never
 * rewritten; upcasting happens in memory on load.
 */
export function upcast(
  type: EventType,
  version: number,
  payload: unknown,
): { version: number; payload: unknown } {
  let v = version;
  let p = payload;
  if (type === "interviewer_turn" && v === 0) {
    const old = p as { decision?: unknown; usage?: unknown };
    p = { decision: old.decision, basedOnVersion: 0, usage: old.usage };
    v = 1;
  }
  return { version: v, payload: p };
}

export interface ParsedLine {
  event: SessionEvent;
  upcastFrom: number | null;
}

/** Parse one stored line, upcast it and validate the payload. Throws on invalid input. */
export function parseLedgerLine(line: string): ParsedLine {
  const parsedJson: unknown = JSON.parse(line);
  if (typeof parsedJson !== "object" || parsedJson === null) {
    throw new Error("line is not an object");
  }
  const raw = parsedJson as Record<string, unknown>;
  const type = raw.type;
  if (typeof type !== "string" || !(type in payloadSchemas)) {
    throw new Error(`unknown event type ${JSON.stringify(type)}`);
  }
  if (
    typeof raw.eventId !== "string" ||
    typeof raw.sessionId !== "string" ||
    typeof raw.sequence !== "number" ||
    typeof raw.serverTime !== "string" ||
    typeof raw.v !== "number"
  ) {
    throw new Error("invalid event envelope");
  }
  const upcasted = upcast(type as EventType, raw.v, raw.payload);
  const schema = payloadSchemas[type as EventType];
  const parsed = schema.safeParse(upcasted.payload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `invalid ${type} payload at ${issue?.path.join(".") || "(root)"}: ${issue?.message ?? "unknown"}`,
    );
  }
  const event: SessionEvent = {
    v: upcasted.version,
    eventId: raw.eventId,
    sessionId: raw.sessionId,
    sequence: raw.sequence,
    serverTime: raw.serverTime,
    type,
    payload: parsed.data,
  } as SessionEvent;
  return { event, upcastFrom: upcasted.version === raw.v ? null : raw.v };
}

export function serializeEvent(event: SessionEvent): string {
  return JSON.stringify(event);
}

export function phaseIndex(phase: Phase): number {
  return PHASES.indexOf(phase);
}
