import { getRuntime } from "@/lib/api/runtime";
import {
  asRecord,
  clientIdFrom,
  failure,
  json,
  readJson,
  toResponse,
} from "@/lib/api/http";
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
  request: Request,
  context: Params,
): Promise<Response> {
  try {
    const { id } = await context.params;
    const runtime = getRuntime();
    const body = asRecord(await readJson(request));
    const clientId = clientIdFrom(request, body);
    const snapshot = await runtime.store.beginRequest(id, clientId);
    const state = snapshot.state;
    if (state.config.input !== "voice") {
      return failure(409, "not_voice", "This session was started in text mode");
    }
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
      return failure(409, "budget_exhausted", "The session budget is spent", {
        scope: "session",
      });
    }
    if (
      dailySpend(runtime.store, runtime.store.now()) >= runtime.dailyBudgetUsd
    ) {
      return failure(409, "budget_exhausted", "Today's budget is spent", {
        scope: "daily",
      });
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
    return toResponse(error);
  }
}
