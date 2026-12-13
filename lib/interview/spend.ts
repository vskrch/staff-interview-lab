/** Daily budget helpers (SPEC §12): spend is summed from the ledger on the
 * local calendar day, so it resets at local midnight. */
import { spendOnDay } from "./budget";
import type { LedgerStore } from "./store";

export function dailySpend(store: LedgerStore, now: Date): number {
  const sessions = store.list().map((summary) => {
    try {
      return store.events(summary.sessionId);
    } catch {
      return [];
    }
  });
  return spendOnDay(sessions, now);
}
