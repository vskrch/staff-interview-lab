/**
 * Time, phases and gate context (SPEC §6.1, §6.2, §16.3). Pure functions.
 * The route owns appends; these functions decide what the route should do.
 */
import { phaseBudgets, type Policy } from "./content";
import { gate } from "./policy";
import type {
  GateContext,
  GateDecision,
  Phase,
  SessionEvent,
  SessionState,
  TurnDecision,
} from "./types";

/** Budgets in ms for this session; drills reserve `drill.wrapUpMin`. */
export function budgetsFor(
  state: Pick<SessionState, "config">,
  policy: Policy,
): Record<Phase, number> {
  const { config } = state;
  if (config.mode === "drill" && config.focus) {
    const base = phaseBudgets(policy, config.durationMin);
    const phase = policy.drill.phaseFor[config.focus];
    if (phase === undefined) {
      throw new Error(`No drill phase for focus ${config.focus}`);
    }
    const wrapUp = policy.drill.wrapUpMin * 60_000;
    const focus = Math.max(0, config.durationMin * 60_000 - wrapUp);
    const out = {} as Record<Phase, number>;
    for (const id of Object.keys(base) as Phase[]) out[id] = 0;
    out[phase] = focus;
    out.wrap_up = wrapUp;
    return out;
  }
  return phaseBudgets(policy, config.durationMin);
}

export function remainingMs(
  state: SessionState,
  policy: Policy,
  now: Date,
): number {
  const total = state.config.durationMin * 60_000;
  const elapsed =
    state.activeElapsedMs +
    (state.status === "active"
      ? Math.max(0, now.getTime() - Date.parse(state.lastEventAt))
      : 0);
  return total - elapsed;
}

/** The forced wrap-up target, when the remaining time is at or below its budget. */
export function forcedWrapUp(
  state: SessionState,
  policy: Policy,
  now: Date,
): Phase | null {
  if (state.status !== "active") return null;
  if (state.phase === "wrap_up") return null;
  const budgets = budgetsFor(state, policy);
  if (remainingMs(state, policy, now) <= budgets.wrap_up) return "wrap_up";
  return null;
}

/** Time ended and the candidate has stopped speaking, or the end grace ran out. */
export function endReady(
  state: SessionState,
  policy: Policy,
  now: Date,
  candidateSpeaking: boolean,
): boolean {
  if (state.status !== "active") return false;
  const remaining = remainingMs(state, policy, now);
  if (remaining > 0) return false;
  if (!candidateSpeaking) return true;
  return remaining <= -policy.endGraceS * 1000;
}

export function secondsSince(iso: string | null, now: Date): number {
  if (!iso) return Number.POSITIVE_INFINITY;
  return Math.max(0, (now.getTime() - Date.parse(iso)) / 1000);
}

export interface TurnFlags {
  candidateSpeaking: boolean;
  interviewerSpeaking: boolean;
  explicitRequest: boolean;
  decisionInFlight: boolean;
}

/** Assemble the oracle's gate context from folded state. */
export function gateContext(
  state: SessionState,
  policy: Policy,
  now: Date,
  flags: TurnFlags,
): GateContext {
  return {
    paused: state.status === "paused",
    ended: state.status === "ended",
    remainingS: remainingMs(state, policy, now) / 1000,
    candidateSpeaking: flags.candidateSpeaking,
    interviewerSpeaking: flags.interviewerSpeaking,
    decisionInFlight: flags.decisionInFlight,
    explicitRequest: flags.explicitRequest,
    unansweredCandidateTurn:
      state.lastCandidateSequence > state.lastInterviewerSequence,
    sSinceInterviewerUtterance: secondsSince(state.lastInterviewerAt, now),
    sSinceCandidateActivity: secondsSince(state.lastActivityAt, now),
    sSinceLastCheckin: secondsSince(state.lastCheckinAt, now),
  };
}

export function decideGate(
  state: SessionState,
  policy: Policy,
  now: Date,
  flags: TurnFlags,
): GateDecision {
  return gate(gateContext(state, policy, now, flags), policy);
}

/** The fixed closing turn; the last candidate event is its evidence when one exists. */
export function closingDecision(
  events: readonly SessionEvent[],
  policy: Policy,
): TurnDecision {
  const lastCandidate = [...events]
    .reverse()
    .find((e) => e.type === "candidate_turn");
  const evidence =
    lastCandidate?.eventId ??
    events.find((e) => e.type === "session_started")?.eventId ??
    "";
  return {
    action: "answer",
    utterance: policy.closingLine,
    revealConstraintIds: [],
    evidenceEventIds: [evidence],
    rationaleCode: "time_management",
  };
}

/** The deterministic opening turn (SPEC §6.2, §16.3). */
export function openingDecision(input: {
  prompt: string;
  policy: Policy;
  sessionStartedEventId: string;
  focus?: SessionState["config"]["focus"];
}): TurnDecision {
  const suffix =
    input.focus === undefined
      ? input.policy.openingSuffix
      : (input.policy.drill.openings[input.focus] ??
        input.policy.openingSuffix);
  return {
    action: "answer",
    utterance: `${input.prompt}\n\n${suffix}`,
    revealConstraintIds: [],
    evidenceEventIds: [input.sessionStartedEventId],
    rationaleCode: "requirement_gap",
  };
}
