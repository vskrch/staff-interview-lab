/**
 * Cost and budget rules (SPEC §12). Pure: the ledger stores the cost each
 * provider call reported; these helpers price usage, reserve the evaluator and
 * decide when a session or a day is out of budget.
 */
import type { Pricing } from "./content";
import type { SessionEvent, Usage } from "./types";

export class PricingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PricingError";
  }
}

function priceEntry(pricing: Pricing, model: string) {
  const entry = pricing.models[model];
  if (!entry) throw new PricingError(`No price for model ${model}`);
  return entry;
}

/**
 * Estimate one provider call's cost. Text input excludes the cached subset when
 * a cached price exists; a cached subset with no cached price is billed normally.
 */
export function costOf(
  usage: Omit<Usage, "costUsd">,
  model: string,
  pricing: Pricing,
): number {
  const entry = priceEntry(pricing, model);
  let cost = 0;
  const input = usage.inputTokens ?? 0;
  const cached = Math.min(usage.cachedInputTokens ?? 0, input);
  if (entry.inputPer1M !== undefined) {
    const uncached = input - cached;
    const cachedRate = entry.cachedInputPer1M ?? entry.inputPer1M;
    cost += (uncached * entry.inputPer1M + cached * cachedRate) / 1_000_000;
  } else if (entry.textInputPer1M !== undefined) {
    cost += (input * entry.textInputPer1M) / 1_000_000;
  }
  if (usage.outputTokens !== undefined) {
    if (entry.outputPer1M !== undefined) {
      cost += (usage.outputTokens * entry.outputPer1M) / 1_000_000;
    } else if (entry.audioOutputPer1M !== undefined) {
      cost += (usage.outputTokens * entry.audioOutputPer1M) / 1_000_000;
    }
  }
  if (usage.audioSeconds !== undefined && entry.audioPerMin !== undefined) {
    cost += (usage.audioSeconds / 60) * entry.audioPerMin;
  }
  if (
    cost === 0 &&
    input === 0 &&
    (usage.outputTokens ?? 0) === 0 &&
    (usage.audioSeconds ?? 0) === 0
  ) {
    return 0;
  }
  if (cost === 0) {
    throw new PricingError(
      `Price for model ${model} cannot price this usage (tokens/audio missing rates)`,
    );
  }
  return cost;
}

export function evaluatorReserve(pricing: Pricing): number {
  return pricing.evaluatorReserveUsd;
}

/** True when the session must end before spending its evaluator reserve. */
export function sessionCapReached(
  spendUsd: number,
  sessionBudgetUsd: number,
  reserveUsd: number,
): boolean {
  return spendUsd >= sessionBudgetUsd - reserveUsd;
}

export interface StartDecision {
  allowed: boolean;
  reason?: "daily_budget" | "session_budget";
  availableUsd: number;
}

/**
 * Decide whether a new session (or voice token) fits today's budget.
 *
 * Stricter than refusing only once spend reaches the daily cap: a new session
 * is allowed only when its full session budget fits in what remains of today's
 * budget, so one session can never overrun DAILY_BUDGET_USD (SPEC §12).
 */
export function canStart(input: {
  dailySpendUsd: number;
  dailyBudgetUsd: number;
  sessionBudgetUsd?: number;
  reserveUsd?: number;
}): StartDecision {
  const available = input.dailyBudgetUsd - input.dailySpendUsd;
  if (available <= 0) {
    return { allowed: false, reason: "daily_budget", availableUsd: 0 };
  }
  const needed =
    input.sessionBudgetUsd !== undefined
      ? Math.max(input.reserveUsd ?? 0, input.sessionBudgetUsd)
      : (input.reserveUsd ?? 0);
  if (needed > 0 && available < needed) {
    return { allowed: false, reason: "daily_budget", availableUsd: available };
  }
  if (
    input.sessionBudgetUsd !== undefined &&
    input.reserveUsd !== undefined &&
    input.sessionBudgetUsd <= input.reserveUsd
  ) {
    return {
      allowed: false,
      reason: "session_budget",
      availableUsd: available,
    };
  }
  return { allowed: true, availableUsd: available };
}

/** Local calendar day key, so the daily budget resets at local midnight. */
export function dayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${String(year)}-${month}-${day}`;
}

/** Spend recorded on one local day, across every session's events. */
export function spendOnDay(
  sessions: readonly (readonly SessionEvent[])[],
  day: Date,
): number {
  const key = dayKey(day);
  let total = 0;
  for (const events of sessions) {
    for (const event of events) {
      if (dayKey(new Date(event.serverTime)) !== key) continue;
      if (
        event.type === "interviewer_turn" ||
        event.type === "decision_rejected" ||
        event.type === "assessment_created"
      ) {
        total += event.payload.usage.costUsd;
      } else if (event.type === "provider_event" && event.payload.usage) {
        total += event.payload.usage.costUsd;
      }
    }
  }
  return total;
}

export const PRICE_STALE_DAYS = 90;

/** Human-readable TD-7 warning for startup logs and Diagnostics. */
export function pricingWarning(pricing: Pricing, now: Date): string | null {
  const stale = stalePrices(pricing, now);
  const first = stale[0];
  if (!first) return null;
  return `Price data is stale for ${stale
    .map((price) => price.model)
    .join(
      ", ",
    )} (oldest checked ${first.checked}, ${String(first.ageDays)} days ago). Costs are estimates.`;
}

export interface StalePrice {
  model: string;
  checked: string;
  ageDays: number;
}

/** TD-7: warn when a price was checked more than 90 days before `now`. */
export function stalePrices(pricing: Pricing, now: Date): StalePrice[] {
  const out: StalePrice[] = [];
  for (const [model, entry] of Object.entries(pricing.models)) {
    const checked = Date.parse(`${entry.checked}T00:00:00Z`);
    if (Number.isNaN(checked)) {
      out.push({
        model,
        checked: entry.checked,
        ageDays: Number.POSITIVE_INFINITY,
      });
      continue;
    }
    const ageDays = Math.floor((now.getTime() - checked) / 86_400_000);
    if (ageDays > PRICE_STALE_DAYS)
      out.push({ model, checked: entry.checked, ageDays });
  }
  return out.sort((a, b) => a.model.localeCompare(b.model));
}
