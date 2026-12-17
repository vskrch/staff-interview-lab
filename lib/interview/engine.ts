/**
 * The turn loop (SPEC §6, §15 scripted cases): gate → brain → validate → retry
 * once → append, plus phase transitions, the forced wrap-up, the end at time
 * with grace, staleness, ledger ops and the budget cap.
 *
 * Everything is injected (store, brain, clock) so the scripted-session runner
 * and the e2e mock drive exactly the code the live route runs.
 */
import { costOf } from "./budget";
import { buildContext, type TranscriptEntry } from "./context";
import type { ContentBundle } from "./content";
import { DECISION_JSON_SCHEMA, DECISION_SCHEMA_NAME } from "./decision-schema";
import { LedgerError, type AppendInput, type LedgerStore } from "./store";
import {
  closingDecision,
  decideGate,
  endReady,
  forcedWrapUp,
  remainingMs,
} from "./turn";
import { validateDecision } from "./validate";
import type {
  GateDecision,
  SessionEvent,
  TextModel,
  TurnDecision,
  Usage,
} from "./types";

export interface EngineDeps {
  content: ContentBundle;
  store: LedgerStore;
  /** Decision model. A scripted model in tests; the OpenAI adapter in live mode. */
  brain: TextModel;
  /** Wall clock. Tests pass their FakeClock's time. */
  now?: () => Date;
  budget?: {
    sessionBudgetUsd: number;
    reserveUsd: number;
  };
}

export interface TurnFlags {
  candidateSpeaking?: boolean;
  interviewerSpeaking?: boolean;
  explicitRequest?: boolean;
}

export interface TurnResult {
  gate: GateDecision;
  interviewerTurn: SessionEvent | null;
  ended: boolean;
  /** True when an accepted decision was discarded because a newer turn landed. */
  stale?: boolean;
}

interface Inflight {
  count: number;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function transcriptOf(
  events: readonly SessionEvent[],
): TranscriptEntry[] {
  const out: TranscriptEntry[] = [];
  for (const event of events) {
    if (event.type === "candidate_turn") {
      out.push({
        eventId: event.eventId,
        speaker: "candidate",
        text: event.payload.text,
      });
    } else if (event.type === "interviewer_turn") {
      // An accepted `wait` is stored as an interviewer_turn with no utterance;
      // it is silence, not a transcript line.
      if (event.payload.decision.utterance.trim() === "") continue;
      out.push({
        eventId: event.eventId,
        speaker: "interviewer",
        text: event.payload.decision.utterance,
      });
    } else if (event.type === "hint_given") {
      out.push({
        eventId: event.eventId,
        speaker: "hint",
        level: event.payload.level,
        text: event.payload.text,
      });
    }
  }
  return out;
}

/** Strip the strict-schema nulls so the SPEC schema sees absent fields. */
export function normalizeDecision(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null) return raw;
  const record = { ...(raw as Record<string, unknown>) };
  if (record.phase === null) delete record.phase;
  if (record.ledger === null) delete record.ledger;
  return record;
}

export class Engine {
  private readonly content: ContentBundle;
  private readonly store: LedgerStore;
  private readonly brain: TextModel;
  private readonly now: () => Date;
  private readonly budget: EngineDeps["budget"];
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly inflight = new Map<string, Inflight>();

  constructor(deps: EngineDeps) {
    this.content = deps.content;
    this.store = deps.store;
    this.brain = deps.brain;
    this.now = deps.now ?? (() => new Date());
    this.budget = deps.budget;
  }

  private async withLock<T>(
    sessionId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const previous = this.locks.get(sessionId) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    this.locks.set(
      sessionId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  /** SPEC §16.2: a hint is refused while a decision is in flight. */
  decisionInFlight(sessionId: string): boolean {
    return this.inFlightCount(sessionId) > 0;
  }

  private inFlightCount(sessionId: string): number {
    return this.inflight.get(sessionId)?.count ?? 0;
  }

  private enter(sessionId: string): void {
    const current = this.inflight.get(sessionId)?.count ?? 0;
    this.inflight.set(sessionId, { count: current + 1 });
  }

  private leave(sessionId: string): void {
    const current = this.inflight.get(sessionId)?.count ?? 0;
    if (current <= 1) this.inflight.delete(sessionId);
    else this.inflight.set(sessionId, { count: current - 1 });
  }

  /** Gate, brain, validation and append for one `/turn` call. */
  async turn(
    sessionId: string,
    clientId: string,
    flags: TurnFlags = {},
  ): Promise<TurnResult> {
    if (!UUID_RE.test(sessionId)) {
      throw new Error("sessionId must be a UUID");
    }
    return this.withLock(sessionId, async () => {
      await this.store.beginRequest(sessionId, clientId);
      return this.runTurn(sessionId, {
        candidateSpeaking: flags.candidateSpeaking ?? false,
        interviewerSpeaking: flags.interviewerSpeaking ?? false,
        explicitRequest: flags.explicitRequest ?? false,
      });
    });
  }

  private async runTurn(
    sessionId: string,
    flags: {
      candidateSpeaking: boolean;
      interviewerSpeaking: boolean;
      explicitRequest: boolean;
    },
  ): Promise<TurnResult> {
    const policy = this.content.policy;
    const state = this.store.state(sessionId);
    if (state.status !== "active") {
      return {
        gate: "hold",
        interviewerTurn: null,
        ended: state.status === "ended",
      };
    }

    const now = this.now();
    const events = this.store.events(sessionId);
    const remaining = remainingMs(state, policy, now);

    if (remaining <= 0) {
      if (!endReady(state, policy, now, flags.candidateSpeaking)) {
        return { gate: "hold", interviewerTurn: null, ended: false };
      }
      const closing = await this.store.append(sessionId, {
        type: "interviewer_turn",
        payload: {
          decision: closingDecision(events, policy),
          basedOnVersion: state.version,
          usage: { costUsd: 0 },
        },
        origin: "server",
      });
      await this.store.append(sessionId, {
        type: "ended",
        payload: { reason: "time" },
        origin: "server",
      });
      return { gate: "hold", interviewerTurn: closing, ended: true };
    }

    const wrap = forcedWrapUp(state, policy, now);
    if (wrap !== null) {
      await this.store.append(sessionId, {
        type: "phase_changed",
        payload: { from: state.phase, to: wrap, reason: "time" },
        origin: "server",
      });
    }

    const current = this.store.state(sessionId);

    // The cap ends the session even when the gate would hold: it is a time-like
    // boundary, not a turn.
    const cap = this.budget;
    if (cap && current.spendUsd >= cap.sessionBudgetUsd - cap.reserveUsd) {
      const closing = await this.store.append(sessionId, {
        type: "interviewer_turn",
        payload: {
          decision: closingDecision(this.store.events(sessionId), policy),
          basedOnVersion: current.version,
          usage: { costUsd: 0 },
        },
        origin: "server",
      });
      await this.store.append(sessionId, {
        type: "ended",
        payload: { reason: "budget" },
        origin: "server",
      });
      return { gate: "hold", interviewerTurn: closing, ended: true };
    }

    const gate = decideGate(current, policy, now, {
      candidateSpeaking: flags.candidateSpeaking,
      interviewerSpeaking: flags.interviewerSpeaking,
      explicitRequest: flags.explicitRequest,
      decisionInFlight: this.inFlightCount(sessionId) > 0,
    });
    if (gate === "hold") {
      return { gate, interviewerTurn: null, ended: false };
    }

    this.enter(sessionId);
    try {
      return await this.decideAndAppend(sessionId, gate, flags);
    } finally {
      this.leave(sessionId);
    }
  }

  private async decideAndAppend(
    sessionId: string,
    gate: Exclude<GateDecision, "hold">,
    flags: { candidateSpeaking: boolean; interviewerSpeaking: boolean },
  ): Promise<TurnResult> {
    const policy = this.content.policy;
    const before = this.store.state(sessionId);
    const basedOnVersion = before.version;
    const card = this.content.cardsById.get(before.config.cardId);
    if (!card) throw new Error(`Unknown card ${before.config.cardId}`);

    const build = (reasons: string[] = []) => {
      const state = this.store.state(sessionId);
      const events = this.store.events(sessionId);
      const context = buildContext({
        interviewerPrompt: this.content.interviewerPrompt,
        card,
        level: state.config.level,
        mode: state.config.mode,
        focus: state.config.focus,
        phase: state.phase,
        rubric: this.content.rubric,
        policy,
        transcript: transcriptOf(events),
        ledger: {
          assumptions: state.assumptions,
          contradictions: state.contradictions,
        },
        graph: state.graph,
        revealedConstraints: state.revealedConstraintIds,
        remainingS: remainingMs(state, policy, this.now()) / 1000,
      });
      const messages = [
        { role: "system" as const, content: context.system },
        ...context.messages,
      ];
      if (reasons.length > 0) {
        messages.push({
          role: "user" as const,
          content: `<rejections>${reasons.join("\n")}</rejections>\nThe previous decision was rejected. Reply with a corrected decision.`,
        });
      }
      return messages;
    };

    const call = async (reasons: string[] = []) => {
      // The adapter also enforces its own timeout; the race here guarantees
      // that any TextModel, including a hung mock, fails within the budget
      // (SPEC §6.4: an exceeded brainTimeoutS is a failed attempt).
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(
              new Error(
                `brain timed out after ${String(policy.brainTimeoutS)} s`,
              ),
            );
          }, policy.brainTimeoutS * 1000);
        });
        return await Promise.race([
          this.brain.generateObject({
            schema: DECISION_JSON_SCHEMA,
            schemaName: DECISION_SCHEMA_NAME,
            messages: build(reasons),
            maxOutputTokens: 400,
            timeoutMs: policy.brainTimeoutS * 1000,
          }),
          timeout,
        ]);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await this.store.append(sessionId, {
          type: "provider_event",
          payload: {
            kind: "error",
            detail: { stage: "decision", message },
          },
          origin: "server",
        });
        return null;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };

    const movedResult = (): TurnResult | null => {
      const current = this.store.state(sessionId);
      if (current.status !== "active") {
        return {
          gate: "hold",
          interviewerTurn: null,
          ended: current.status === "ended",
        };
      }
      const moved = this.store
        .events(sessionId)
        .some(
          (event) =>
            event.sequence > basedOnVersion &&
            (event.type === "candidate_turn" ||
              event.type === "paused" ||
              event.type === "resumed"),
        );
      if (!moved) return null;
      const now = this.now();
      const regate = decideGate(current, policy, now, {
        candidateSpeaking: flags.candidateSpeaking,
        interviewerSpeaking: flags.interviewerSpeaking,
        explicitRequest: false,
        decisionInFlight: false,
      });
      return { gate: regate, interviewerTurn: null, ended: false, stale: true };
    };

    const discardResult = async (usage: Usage): Promise<TurnResult | null> => {
      const result = movedResult();
      if (!result) return null;
      await this.recordDiscardedUsage(sessionId, usage);
      return result;
    };

    const first = await call();
    if (first === null) return this.stoppedResult(sessionId, gate);
    const discardedFirst = await discardResult(first.usage);
    if (discardedFirst) return discardedFirst;

    const check = (raw: unknown) =>
      validateDecision({
        raw: normalizeDecision(raw),
        state: this.store.state(sessionId),
        card,
        policy,
        events: this.store.events(sessionId),
        gate,
      });

    let accepted = check(first.object);
    let usage: Usage = first.usage;
    if (!accepted.ok) {
      const rejected = await this.appendWhileActive(sessionId, {
        type: "decision_rejected",
        payload: {
          reasons: accepted.reasons,
          raw: first.object,
          attempt: 1,
          usage,
        },
        origin: "server",
        requireUninterruptedSince: basedOnVersion,
      });
      if (!rejected) {
        await this.recordDiscardedUsage(sessionId, usage);
        return movedResult() ?? this.stoppedResult(sessionId, gate);
      }
      const second = await call(accepted.reasons);
      if (second === null) return this.stoppedResult(sessionId, gate);
      const discardedSecond = await discardResult(second.usage);
      if (discardedSecond) return discardedSecond;
      usage = second.usage;
      accepted = check(second.object);
      if (!accepted.ok) {
        const rejectedAgain = await this.appendWhileActive(sessionId, {
          type: "decision_rejected",
          payload: {
            reasons: accepted.reasons,
            raw: second.object,
            attempt: 2,
            usage,
          },
          origin: "server",
          requireUninterruptedSince: basedOnVersion,
        });
        if (!rejectedAgain) {
          await this.recordDiscardedUsage(sessionId, usage);
          return movedResult() ?? this.stoppedResult(sessionId, gate);
        }
        return { gate, interviewerTurn: null, ended: false };
      }
    }

    const decision: TurnDecision = accepted.decision;
    const latest = this.store.state(sessionId);
    const batch: Omit<AppendInput, "requireStatus">[] = [];
    const hasPhaseChange =
      decision.action === "transition" && decision.phase !== undefined;
    if (hasPhaseChange && decision.phase !== undefined) {
      batch.push({
        type: "phase_changed",
        payload: {
          from: latest.phase,
          to: decision.phase,
          reason: "decision",
        },
        origin: "server",
        requireUninterruptedSince: basedOnVersion,
      });
    }
    batch.push({
      type: "interviewer_turn",
      payload: { decision, basedOnVersion, usage },
      origin: "server",
      requireUninterruptedSince: basedOnVersion,
    });
    for (const op of decision.ledger ?? []) {
      const type =
        op.op === "assume"
          ? "assumption_recorded"
          : op.op === "retract"
            ? "assumption_retracted"
            : op.op === "contradiction"
              ? "contradiction_flagged"
              : "contradiction_repaired";
      batch.push({
        type,
        payload: { text: op.text, eventIds: op.eventIds },
        origin: "server",
        requireUninterruptedSince: basedOnVersion,
      });
    }
    const appended = await this.appendAllWhileActive(sessionId, batch);
    if (!appended) {
      await this.recordDiscardedUsage(sessionId, usage);
      return movedResult() ?? this.stoppedResult(sessionId, gate);
    }
    const interviewerTurn = appended[hasPhaseChange ? 1 : 0];
    if (!interviewerTurn) {
      throw new Error(
        "The decision batch did not include its interviewer turn",
      );
    }
    return { gate, interviewerTurn, ended: false };
  }

  /**
   * SPEC §12: every provider call records its usage. A decision discarded by a
   * pause, end, stale race or write conflict never becomes an interviewer turn,
   * so its cost is recorded as a usage event instead.
   */
  private async recordDiscardedUsage(
    sessionId: string,
    usage: Usage,
  ): Promise<void> {
    await this.store.append(sessionId, {
      type: "provider_event",
      payload: { kind: "usage", detail: { stage: "decision" }, usage },
      origin: "server",
    });
  }

  /** Hold result when the session is paused or ended; null while active. */
  private inactiveResult(sessionId: string): TurnResult | null {
    const status = this.store.state(sessionId).status;
    if (status === "active") return null;
    return { gate: "hold", interviewerTurn: null, ended: status === "ended" };
  }

  private stoppedResult(sessionId: string, gate: GateDecision): TurnResult {
    return (
      this.inactiveResult(sessionId) ?? {
        gate,
        interviewerTurn: null,
        ended: false,
      }
    );
  }

  /**
   * Append a server event only if the session is still active at write time,
   * so a pause or end during a slow call cannot race the append.
   */
  private async appendWhileActive(
    sessionId: string,
    input: Omit<AppendInput, "requireStatus">,
  ): Promise<SessionEvent | null> {
    try {
      return await this.store.append(sessionId, {
        ...input,
        requireStatus: "active",
      });
    } catch (error) {
      if (error instanceof LedgerError && error.code === "state_conflict") {
        return null;
      }
      throw error;
    }
  }

  /**
   * Append a whole decision batch (phase change, turn and ledger ops) under one
   * store lock, so a pause or end cannot split a committed decision in half.
   */
  private async appendAllWhileActive(
    sessionId: string,
    inputs: readonly Omit<AppendInput, "requireStatus">[],
  ): Promise<SessionEvent[] | null> {
    try {
      return await this.store.appendAll(
        sessionId,
        inputs.map((input) => ({ ...input, requireStatus: "active" })),
      );
    } catch (error) {
      if (error instanceof LedgerError && error.code === "state_conflict") {
        return null;
      }
      throw error;
    }
  }

  /** Estimated cost of one call under the configured pricing. */
  cost(usage: Omit<Usage, "costUsd">, model: string): number {
    return costOf(usage, model, this.content.pricing);
  }
}

export function createEngine(deps: EngineDeps): Engine {
  return new Engine(deps);
}
