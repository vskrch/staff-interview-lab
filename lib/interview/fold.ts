/** Pure, deterministic fold of the session ledger (SPEC §5, §16.1). */
import type {
  ContradictionRecord,
  EventPayloadMap,
  EventType,
  SessionEvent,
  SessionState,
} from "./types";

type EventOf<K extends EventType> = Extract<SessionEvent, { type: K }>;

function ms(iso: string): number {
  const value = Date.parse(iso);
  if (Number.isNaN(value)) throw new Error(`Invalid timestamp ${iso}`);
  return value;
}

function usageCost(event: SessionEvent): number {
  switch (event.type) {
    case "interviewer_turn":
    case "decision_rejected":
    case "assessment_created":
      return event.payload.usage.costUsd;
    case "provider_event":
      return event.payload.usage?.costUsd ?? 0;
    default:
      return 0;
  }
}

function intersects(a: string[], b: string[]): boolean {
  return a.some((id) => b.includes(id));
}

function initialState(event: EventOf<"session_started">): SessionState {
  return {
    sessionId: event.payload.sessionId,
    config: event.payload,
    status: "active",
    phase: "requirements",
    activeElapsedMs: 0,
    version: event.sequence,
    revealedConstraintIds: [],
    assumptions: [],
    contradictions: [],
    graph: null,
    latestScene: null,
    latestClientSeq: -1,
    lastInterviewerAt: null,
    lastCandidateAt: null,
    lastCandidateSequence: 0,
    lastInterviewerSequence: 0,
    lastActivityAt: null,
    lastCheckinAt: null,
    phaseStartedAt: event.serverTime,
    spendUsd: 0,
    hintLevels: {},
    hintCount: 0,
    assessment: null,
    endedReason: null,
    lastEventAt: event.serverTime,
    pausedSince: null,
  };
}

/**
 * Apply one event to a state. `openSince` is the timestamp of the last event,
 * so the caller can add the currently open interval when a live clock is used.
 */
export function applyEvent(
  state: SessionState,
  event: SessionEvent,
): SessionState {
  const next: SessionState = {
    ...state,
    version: event.sequence,
    lastEventAt: event.serverTime,
    assumptions: [...state.assumptions],
    contradictions: state.contradictions.map((c) => ({ ...c })),
    revealedConstraintIds: [...state.revealedConstraintIds],
    hintLevels: { ...state.hintLevels },
  };
  const at = ms(event.serverTime);

  next.spendUsd += usageCost(event);

  // Active time accrues between consecutive events. Pauses and ends set their
  // own boundary (`effectiveAt` for a recovery pause), so they are excluded here.
  if (
    state.status === "active" &&
    event.type !== "paused" &&
    event.type !== "ended"
  ) {
    next.activeElapsedMs =
      state.activeElapsedMs + Math.max(0, at - ms(state.lastEventAt));
  }

  switch (event.type) {
    case "session_started":
      return initialState(event);
    case "candidate_turn":
      next.lastCandidateAt = event.payload.endedAt;
      next.lastCandidateSequence = event.sequence;
      next.lastActivityAt = event.serverTime;
      break;
    case "interviewer_turn":
      next.lastInterviewerAt = event.serverTime;
      next.lastInterviewerSequence = event.sequence;
      next.lastActivityAt = event.serverTime;
      for (const id of event.payload.decision.revealConstraintIds) {
        if (!next.revealedConstraintIds.includes(id))
          next.revealedConstraintIds.push(id);
      }
      if (event.payload.decision.rationaleCode === "silence_checkin") {
        next.lastCheckinAt = event.serverTime;
      }
      break;
    case "decision_rejected":
      break;
    case "diagram_revision":
      next.graph = event.payload.graph;
      next.latestScene = event.payload.scene;
      next.latestClientSeq = event.payload.clientSeq;
      next.lastActivityAt = event.serverTime;
      break;
    case "assumption_recorded":
      next.assumptions.push({
        text: event.payload.text,
        eventIds: [...event.payload.eventIds],
        eventId: event.eventId,
      });
      break;
    case "assumption_retracted":
      next.assumptions = next.assumptions.filter(
        (a) =>
          !(
            a.text === event.payload.text ||
            intersects(a.eventIds, event.payload.eventIds)
          ),
      );
      break;
    case "contradiction_flagged": {
      const record: ContradictionRecord = {
        text: event.payload.text,
        eventIds: [...event.payload.eventIds],
        repaired: false,
        flaggedEventId: event.eventId,
      };
      next.contradictions.push(record);
      break;
    }
    case "contradiction_repaired": {
      let repaired = false;
      for (let i = next.contradictions.length - 1; i >= 0; i -= 1) {
        const candidate = next.contradictions[i];
        if (
          candidate &&
          !candidate.repaired &&
          (candidate.text === event.payload.text ||
            intersects(candidate.eventIds, event.payload.eventIds))
        ) {
          next.contradictions[i] = {
            ...candidate,
            repaired: true,
            repairedEventId: event.eventId,
          };
          repaired = true;
          break;
        }
      }
      if (!repaired) {
        next.contradictions.push({
          text: event.payload.text,
          eventIds: [...event.payload.eventIds],
          repaired: true,
          flaggedEventId: event.eventId,
          repairedEventId: event.eventId,
        });
      }
      break;
    }
    case "phase_changed":
      next.phase = event.payload.to;
      next.phaseStartedAt = event.serverTime;
      break;
    case "paused": {
      const pauseAt = event.payload.effectiveAt
        ? ms(event.payload.effectiveAt)
        : at;
      if (state.status !== "paused") {
        next.activeElapsedMs =
          state.activeElapsedMs + Math.max(0, pauseAt - ms(state.lastEventAt));
      }
      next.status = "paused";
      next.pausedSince = event.payload.effectiveAt ?? event.serverTime;
      break;
    }
    case "resumed":
      next.status = "active";
      next.pausedSince = null;
      break;
    case "provider_event":
      break;
    case "ended": {
      if (state.status !== "paused") {
        next.activeElapsedMs =
          state.activeElapsedMs + Math.max(0, at - ms(state.lastEventAt));
      }
      next.status = "ended";
      next.endedReason = event.payload.reason;
      next.pausedSince = null;
      break;
    }
    case "assessment_created":
      next.assessment = event.payload.assessment;
      break;
    case "hint_given":
      next.hintLevels[event.payload.phase] = event.payload.level;
      next.hintCount = state.hintCount + 1;
      next.lastInterviewerAt = event.serverTime;
      next.lastInterviewerSequence = event.sequence;
      break;
    default: {
      const exhaustive: never = event;
      throw new Error(`Unhandled event ${(exhaustive as SessionEvent).type}`);
    }
  }
  return next;
}

/** Fold a complete (or prefix) event list. `now` extends an active session to the present. */
export function fold(
  events: readonly SessionEvent[],
  now?: Date,
): SessionState {
  const [first, ...rest] = events;
  if (!first) throw new Error("Cannot fold an empty ledger");
  if (first.type !== "session_started") {
    throw new Error("The first event must be session_started");
  }
  let state = initialState(first);
  for (const event of rest) {
    state = applyEvent(state, event);
  }
  if (now && state.status === "active") {
    const current = now.getTime();
    state.activeElapsedMs += Math.max(0, current - ms(state.lastEventAt));
  }
  return state;
}

/** Active elapsed time at a live instant, without re-folding. */
export function elapsedMsAt(state: SessionState, now: Date): number {
  if (state.status !== "active") return state.activeElapsedMs;
  return (
    state.activeElapsedMs + Math.max(0, now.getTime() - ms(state.lastEventAt))
  );
}

/**
 * Scrub checkpoints: fold the ledger once, remembering a state every
 * `CHECKPOINT_INTERVAL` events, so a scrub step folds at most that many.
 * Keyed by array identity and invalidated when the ledger grows.
 */
const CHECKPOINT_INTERVAL = 256;
interface Checkpoint {
  index: number;
  state: SessionState;
}
const checkpointCache = new WeakMap<
  readonly SessionEvent[],
  { length: number; first: string; last: string; checkpoints: Checkpoint[] }
>();

function cloneState(state: SessionState): SessionState {
  return {
    ...state,
    assumptions: [...state.assumptions],
    contradictions: state.contradictions.map((c) => ({ ...c })),
    revealedConstraintIds: [...state.revealedConstraintIds],
    hintLevels: { ...state.hintLevels },
  };
}

function checkpointsFor(events: readonly SessionEvent[]): Checkpoint[] {
  const first = events[0];
  const last = events.at(-1);
  if (!first || !last) throw new Error("Cannot fold an empty ledger");
  if (first.type !== "session_started") {
    throw new Error("The first event must be session_started");
  }
  const cached = checkpointCache.get(events);
  if (
    cached &&
    cached.length === events.length &&
    cached.first === first.eventId &&
    cached.last === last.eventId
  ) {
    return cached.checkpoints;
  }
  const checkpoints: Checkpoint[] = [];
  let state = initialState(first);
  checkpoints.push({ index: 0, state });
  for (let index = 1; index < events.length; index += 1) {
    const event = events[index];
    if (!event) break;
    state = applyEvent(state, event);
    if (index % CHECKPOINT_INTERVAL === 0) {
      checkpoints.push({ index, state });
    }
  }
  checkpointCache.set(events, {
    length: events.length,
    first: first.eventId,
    last: last.eventId,
    checkpoints,
  });
  return checkpoints;
}

/** SPEC §16.1: equals fold over the events up to and including `sequence`. */
export function stateAt(
  events: readonly SessionEvent[],
  sequence: number,
  now?: Date,
): SessionState {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const event = events[mid];
    if (!event) break;
    if (event.sequence <= sequence) low = mid + 1;
    else high = mid;
  }
  const end = low;
  if (end === 0) throw new Error("Cannot fold an empty ledger");
  const first = events[0];
  if (!first || first.type !== "session_started") {
    throw new Error("The first event must be session_started");
  }
  const checkpoints = checkpointsFor(events);
  const firstCheckpoint = checkpoints[0];
  if (!firstCheckpoint) throw new Error("Cannot fold an empty ledger");
  let checkpoint = firstCheckpoint;
  for (const candidate of checkpoints) {
    if (candidate.index >= end) break;
    checkpoint = candidate;
  }
  let state = cloneState(checkpoint.state);
  for (let index = checkpoint.index + 1; index < end; index += 1) {
    const event = events[index];
    if (!event) break;
    state = applyEvent(state, event);
  }
  if (now && state.status === "active") {
    state.activeElapsedMs += Math.max(0, now.getTime() - ms(state.lastEventAt));
  }
  return state;
}

export function lastSequence(events: readonly SessionEvent[]): number {
  return events.at(-1)?.sequence ?? 0;
}

export function hasType<K extends EventType>(
  event: SessionEvent,
  type: K,
): event is EventOf<K> {
  return event.type === type;
}

export function payloadOf<K extends EventType>(
  event: SessionEvent,
  type: K,
): EventPayloadMap[K] | null {
  return hasType(event, type) ? (event.payload as EventPayloadMap[K]) : null;
}
