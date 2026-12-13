import { getRuntime } from "@/lib/api/runtime";
import { json, toResponse } from "@/lib/api/http";
import { stalePrices } from "@/lib/interview/budget";
import { dailySpend } from "@/lib/interview/spend";

export const dynamic = "force-dynamic";

export function GET(): Response {
  try {
    const runtime = getRuntime();
    const now = runtime.store.now();
    const spend = dailySpend(runtime.store, now);
    return json({
      dailyBudgetUsd: runtime.dailyBudgetUsd,
      dailySpendUsd: spend,
      availableUsd: Math.max(0, runtime.dailyBudgetUsd - spend),
      sessionBudgetUsd: runtime.sessionBudgetUsd,
      stalePrices: stalePrices(runtime.content.pricing, now),
    });
  } catch (error) {
    return toResponse(error);
  }
}
