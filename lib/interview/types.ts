/** Shared domain types for Staff Interview Lab. No React, Next or Node imports. */

export const PHASES = [
  "requirements",
  "estimation",
  "api_data",
  "high_level",
  "deep_dive",
  "wrap_up",
] as const;
export type Phase = (typeof PHASES)[number];

export const LEVELS = ["senior", "staff"] as const;
export type Level = (typeof LEVELS)[number];

export const SESSION_MODES = ["interview", "guided", "drill"] as const;
export type SessionMode = (typeof SESSION_MODES)[number];

export const DRILL_FOCI = [
  "sizing",
  "api_data",
  "reliability",
  "tradeoffs",
] as const;
export type DrillFocus = (typeof DRILL_FOCI)[number];

export type InputMode = "text" | "voice";
export type SessionStatus = "active" | "paused" | "ended";

export interface ContentRef {
  version: string;
  hash: string;
}

export interface SessionConfig {
  sessionId: string;
  cardId: string;
  cardVersion: number;
  level: Level;
  mode: SessionMode;
  /** Present only for drills. */
  focus?: DrillFocus;
  input: InputMode;
  durationMin: number;
  content: {
    interviewerPrompt: ContentRef;
    evaluatorPrompt: ContentRef;
    rubric: ContentRef;
    policy: ContentRef;
  };
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  audioSeconds?: number;
  costUsd: number;
}

export type RationaleCode =
  | "requirement_gap"
  | "ambiguity"
  | "capacity"
  | "api_contract"
  | "data_model"
  | "consistency"
  | "failure_mode"
  | "overload"
  | "isolation"
  | "security"
  | "operations"
  | "cost"
  | "migration"
  | "contradiction"
  | "overclaim"
  | "self_correction"
  | "answer_constraint"
  | "time_management"
  | "silence_checkin";

export type Action = "wait" | "answer" | "clarify" | "probe" | "transition";

export interface LedgerOp {
  op: "assume" | "retract" | "contradiction" | "repair";
  text: string;
  eventIds: string[];
}

export interface TurnDecision {
  action: Action;
  utterance: string;
  revealConstraintIds: string[];
  phase?: Phase;
  evidenceEventIds: string[];
  rationaleCode: RationaleCode;
  ledger?: LedgerOp[];
}

export interface DiagramNode {
  id: string;
  label: string | null;
}

export type EdgeDirection = "forward" | "backward" | "both" | "none";

export interface DiagramEdge {
  from: string;
  to: string;
  direction: EdgeDirection;
  label: string | null;
}

export interface DiagramUnknown {
  kind: "arrow" | "node" | "text" | "frame" | "group";
  id: string;
  detail: string;
}

export interface DiagramGraph {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  unknowns: DiagramUnknown[];
}

/** One debounced whiteboard revision (SPEC §7). */
export interface DiagramRevision {
  clientSeq: number;
  scene: unknown[];
  graph: DiagramGraph;
}

export type Evidence =
  | { eventId: string; quote: string }
  | { eventId: string; node: string }
  | { eventId: string; edge: { from: string; to: string } };

export interface DimensionResult {
  dimensionId: string;
  score: 0 | 1 | 2 | 3 | 4 | null;
  evidence: Evidence[];
  rationale: string;
  drill: string;
}

export interface ContradictionResult {
  eventIds: string[];
  repaired: boolean;
}

export interface Assessment {
  dimensions: DimensionResult[];
  contradictions: ContradictionResult[];
  summary: string;
  coveragePct: number;
  overall: number | null;
  droppedCount: number;
  rubricVersion: string;
  calibrated: boolean;
  model: string;
}

export type ProviderEventKind =
  | "error"
  | "reconnect"
  | "fallback_to_text"
  | "interrupted"
  | "speech_deviation"
  | "latency"
  | "usage";

export interface EventPayloadMap {
  session_started: SessionConfig;
  candidate_turn: {
    text: string;
    source: "text" | "voice";
    startedAt: string;
    endedAt: string;
  };
  interviewer_turn: {
    decision: TurnDecision;
    basedOnVersion: number;
    usage: Usage;
  };
  decision_rejected: {
    reasons: string[];
    raw: unknown;
    attempt: number;
    usage: Usage;
  };
  diagram_revision: {
    clientSeq: number;
    scene: unknown[];
    graph: DiagramGraph;
  };
  assumption_recorded: { text: string; eventIds: string[] };
  assumption_retracted: { text: string; eventIds: string[] };
  contradiction_flagged: { text: string; eventIds: string[] };
  contradiction_repaired: { text: string; eventIds: string[] };
  phase_changed: { from: Phase; to: Phase; reason: "decision" | "time" };
  paused: { reason: "candidate" | "recovery"; effectiveAt?: string };
  resumed: Record<string, never>;
  provider_event: {
    kind: ProviderEventKind;
    detail: Record<string, unknown>;
    usage?: Usage;
  };
  ended: { reason: "time" | "candidate" | "budget" };
  assessment_created: { assessment: Assessment; usage: Usage };
  hint_given: { phase: Phase; level: number; text: string };
}

export type EventType = keyof EventPayloadMap;

export type SessionEvent<T extends EventType = EventType> = {
  [K in T]: {
    v: number;
    eventId: string;
    sessionId: string;
    sequence: number;
    serverTime: string;
    type: K;
    payload: EventPayloadMap[K];
  };
}[T];

export interface LedgerLine {
  v: number;
  eventId: string;
  sessionId: string;
  sequence: number;
  serverTime: string;
  type: EventType;
  payload: unknown;
}

export interface AssumptionRecord {
  text: string;
  eventIds: string[];
  eventId: string;
}

export interface ContradictionRecord {
  text: string;
  eventIds: string[];
  repaired: boolean;
  flaggedEventId: string;
  repairedEventId?: string;
}

export interface SessionState {
  sessionId: string;
  config: SessionConfig;
  status: SessionStatus;
  phase: Phase;
  activeElapsedMs: number;
  version: number;
  revealedConstraintIds: string[];
  assumptions: AssumptionRecord[];
  contradictions: ContradictionRecord[];
  graph: DiagramGraph | null;
  latestScene: unknown[] | null;
  latestClientSeq: number;
  lastInterviewerAt: string | null;
  lastCandidateAt: string | null;
  lastCandidateSequence: number;
  lastInterviewerSequence: number;
  lastActivityAt: string | null;
  lastCheckinAt: string | null;
  phaseStartedAt: string;
  spendUsd: number;
  hintLevels: Partial<Record<Phase, number>>;
  hintCount: number;
  assessment: Assessment | null;
  endedReason: "time" | "candidate" | "budget" | null;
  lastEventAt: string;
  pausedSince: string | null;
}

export interface GateContext {
  paused: boolean;
  ended: boolean;
  remainingS: number;
  candidateSpeaking: boolean;
  interviewerSpeaking: boolean;
  decisionInFlight: boolean;
  explicitRequest: boolean;
  unansweredCandidateTurn: boolean;
  sSinceInterviewerUtterance: number;
  sSinceCandidateActivity: number;
  sSinceLastCheckin: number;
}

export type GateDecision = "turn" | "checkin" | "hold";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface TextModel {
  readonly name: string;
  generateObject(input: {
    schema: Record<string, unknown>;
    schemaName: string;
    messages: ChatMessage[];
    maxOutputTokens?: number;
    timeoutMs: number;
  }): Promise<{ object: unknown; usage: Usage }>;
}

export interface PhaseBudget {
  id: Phase;
  minutesAt45: number;
}
