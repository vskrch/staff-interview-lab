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
    const available = Math.max(0, runtime.dailyBudgetUsd - spend);
    const voiceUnavailableReason =
      runtime.providerMode === "mock"
        ? null
        : !runtime.apiKey
          ? "Voice needs OPENAI_API_KEY in the server environment."
          : available <= 0
            ? "Today's budget is spent."
            : null;
    return json({
      dailyBudgetUsd: runtime.dailyBudgetUsd,
      dailySpendUsd: spend,
      availableUsd: available,
      sessionBudgetUsd: runtime.sessionBudgetUsd,
      providerMode: runtime.providerMode,
      voiceAvailable: voiceUnavailableReason === null,
      voiceUnavailableReason,
      stalePrices: stalePrices(runtime.content.pricing, now),
    });
  } catch (error) {
    return toResponse(error);
  }
}
