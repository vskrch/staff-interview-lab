import { getRuntime } from "@/lib/api/runtime";
import { failure, json } from "@/lib/api/http";
import { sessionCapReached } from "@/lib/interview/budget";
import { dailySpend } from "@/lib/interview/spend";
import { transcriptionKeywords } from "@/lib/interview/voice";
import {
  mintTranscriptionToken,
  VoiceProviderError,
} from "@/lib/providers/voice";

export const dynamic = "force-dynamic";

interface Params {
  params: Promise<{ id: string }>;
}

export async function POST(
  _request: Request,
  context: Params,
): Promise<Response> {
  try {
    const { id } = await context.params;
    const runtime = getRuntime();
    const state = runtime.store.state(id);
    if (state.status === "paused") {
      return failure(409, "session_paused", "The session is paused");
    }
    if (state.status === "ended") {
      return failure(409, "session_ended", "The session has ended");
    }
    if (
      sessionCapReached(
        state.spendUsd,
        runtime.sessionBudgetUsd,
        runtime.content.pricing.evaluatorReserveUsd,
      )
    ) {
      return failure(429, "budget", "The session budget is spent");
    }
    if (
      dailySpend(runtime.store, runtime.store.now()) >= runtime.dailyBudgetUsd
    ) {
      return failure(429, "daily_budget", "Today's budget is spent");
    }
    const card = runtime.content.cardsById.get(state.config.cardId);
    if (!card) {
      return failure(500, "content_error", "The card is missing");
    }
    const keywords = transcriptionKeywords(runtime.content.voice, card);
    if (runtime.providerMode === "mock") {
      return json({
        mode: "mock",
        token: null,
        expiresAt: null,
        model: runtime.transcribeModel,
        keywords,
      });
    }
    if (!runtime.apiKey) {
      return failure(
        503,
        "voice_unavailable",
        "Voice needs OPENAI_API_KEY in the server environment",
      );
    }
    const token = await mintTranscriptionToken({
      apiKey: runtime.apiKey,
      model: runtime.transcribeModel,
      keywords,
    });
    return json({
      mode: "live",
      token: token.value,
      expiresAt: token.expiresAt,
      model: token.model,
    });
  } catch (error) {
    if (error instanceof VoiceProviderError) {
      return failure(error.status, error.code, error.message);
    }
    const message =
      error instanceof Error ? error.message : "Voice unavailable";
    return failure(500, "internal_error", message);
  }
}
