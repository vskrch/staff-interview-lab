/**
 * Interviewer health derived from the ledger (SPEC §6.4, PLAN T7b): after three
 * consecutive turns fail to produce a decision, the client shows
 * "Interviewer unavailable, retrying". The gate keeps running, and the banner
 * clears on the next valid decision.
 */
import type { SessionEvent } from "./types";

export const INTERVIEWER_UNAVAILABLE_AFTER = 3;

interface HealthEvent {
  type: string;
  payload: unknown;
}

/**
 * Counts consecutive failed turns that end without a decision. A valid
 * interviewer turn resets the count.
 */
export function consecutiveInterviewerFailures(
  events: readonly (SessionEvent | HealthEvent)[],
): number {
  let failures = 0;
  for (const event of events) {
    if (event.type === "interviewer_turn") {
      failures = 0;
      continue;
    }
    if (event.type !== "provider_event") continue;
    const payload = event.payload as {
      kind?: unknown;
      detail?: { stage?: unknown };
    };
    if (payload.kind === "error" && payload.detail?.stage === "decision") {
      failures += 1;
    }
  }
  return failures;
}

export function interviewerUnavailable(
  events: readonly (SessionEvent | HealthEvent)[],
): boolean {
  return (
    consecutiveInterviewerFailures(events) >= INTERVIEWER_UNAVAILABLE_AFTER
  );
}
