/**
 * Decision validation (SPEC §6.4). Pure; the brain never bypasses these rules.
 * Returns stable reason codes so tests and the retry prompt can name each failure.
 */
import { cardForLevel, numberSources, type Card } from "./content";
import { decisionSchema, type DecisionInput } from "./events";
import { checkUtterance } from "./policy";
import type { Policy } from "./content";
import {
  PHASES,
  type GateDecision,
  type SessionEvent,
  type SessionState,
} from "./types";

export type ValidationResult =
  { ok: true; decision: DecisionInput } | { ok: false; reasons: string[] };

function schemaReason(path: string, message: string): string {
  return `schema:${path === "" ? "root" : path}:${message}`;
}

/**
 * Validate a decision against the card, the ledger and the gate reason.
 * `checkin` is only passed when the gate returned `checkin`.
 */
export function validateDecision(input: {
  raw: unknown;
  state: SessionState;
  card: Card;
  policy: Policy;
  events: readonly SessionEvent[];
  gate: Exclude<GateDecision, "hold">;
}): ValidationResult {
  const { raw, state, card, policy, events, gate } = input;
  const parsed = decisionSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      reasons: parsed.error.issues
        .map((issue) => schemaReason(issue.path.join("."), issue.message))
        .sort(),
    };
  }
  const decision = parsed.data;
  const levelCard = cardForLevel(card, state.config.level);
  const reasons: string[] = [];

  const candidateTexts = events.flatMap((e) =>
    e.type === "candidate_turn" ? [e.payload.text] : [],
  );

  reasons.push(
    ...checkUtterance(
      {
        action: decision.action,
        text: decision.utterance,
        numberSources: numberSources(card, state.config.level),
        candidateTexts,
        leakPhrases: card.leakPhrases,
      },
      policy,
    ),
  );

  const constraintIds = new Set(levelCard.constraints.map((c) => c.id));
  const allConstraintIds = new Set(card.constraints.map((c) => c.id));
  for (const id of decision.revealConstraintIds) {
    if (!constraintIds.has(id)) {
      reasons.push(
        allConstraintIds.has(id)
          ? `constraint:level:${id}`
          : `constraint:unknown:${id}`,
      );
    }
  }

  const eventsById = new Map(events.map((e) => [e.eventId, e]));
  for (const id of decision.evidenceEventIds) {
    if (!eventsById.has(id)) reasons.push(`evidence:unknown:${id}`);
  }
  for (const op of decision.ledger ?? []) {
    for (const id of op.eventIds) {
      const event = eventsById.get(id);
      if (!event) reasons.push(`ledger:unknown:${id}`);
      else if (event.type !== "candidate_turn") {
        reasons.push(`ledger:not_candidate:${id}`);
      }
    }
  }

  if (decision.action === "transition" && decision.phase !== undefined) {
    const current = PHASES.indexOf(state.phase);
    const next = PHASES.indexOf(decision.phase);
    if (next <= current) reasons.push(`phase:backward:${decision.phase}`);
    if (state.config.mode === "drill" && decision.phase !== "wrap_up") {
      reasons.push(`phase:drill:${decision.phase}`);
    }
  }

  if (gate === "checkin") {
    const allowed =
      decision.action === "wait" ||
      (decision.action === "clarify" &&
        decision.rationaleCode === "silence_checkin");
    if (!allowed) reasons.push(`checkin:${decision.action}`);
  }

  if (reasons.length > 0) {
    return { ok: false, reasons: [...new Set(reasons)].sort() };
  }
  return { ok: true, decision };
}
