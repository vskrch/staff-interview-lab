import { getRuntime } from "@/lib/api/runtime";
import {
  asRecord,
  clientIdFrom,
  failure,
  readJson,
  requireString,
  toResponse,
} from "@/lib/api/http";
import { sessionCapReached, costOf } from "@/lib/interview/budget";
import { dailySpend } from "@/lib/interview/spend";
import {
  mockSpeechPcm,
  PCM_SAMPLE_RATE,
  pcmDurationSeconds,
  requestSpeech,
  SpeechProviderError,
} from "@/lib/providers/speech";

export const dynamic = "force-dynamic";

interface Params {
  params: Promise<{ id: string }>;
}

const HEADERS = {
  "content-type": "audio/pcm",
  "cache-control": "no-store",
  "x-sample-rate": String(PCM_SAMPLE_RATE),
} as const;

export async function POST(
  request: Request,
  context: Params,
): Promise<Response> {
  try {
    const { id } = await context.params;
    const runtime = getRuntime();
    const body = asRecord(await readJson(request));
    const eventId = requireString(body, "eventId");
    const clientId = clientIdFrom(request, body);
    const snapshot = await runtime.store.beginRequest(id, clientId);
    const state = snapshot.state;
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
    const event = runtime.store
      .events(id)
      .find((candidate) => candidate.eventId === eventId);
    if (
      !event ||
      (event.type !== "interviewer_turn" && event.type !== "hint_given")
    ) {
      return failure(
        400,
        "not_speech",
        "Only an interviewer turn or a hint can be spoken",
      );
    }
    const text =
      event.type === "interviewer_turn"
        ? (event.payload as { decision?: { utterance?: unknown } }).decision
            ?.utterance
        : (event.payload as { text?: unknown }).text;
    if (typeof text !== "string" || text.trim() === "") {
      return failure(400, "not_speech", "That event has no speech");
    }

    if (runtime.providerMode === "mock") {
      const pcm = mockSpeechPcm(text);
      const audioSeconds = pcmDurationSeconds(pcm.byteLength);
      await runtime.store.append(id, {
        type: "provider_event",
        payload: {
          kind: "usage",
          detail: { stage: "speech", model: runtime.ttsModel, audioSeconds },
          usage: {
            audioSeconds,
            costUsd: costOf(
              { audioSeconds },
              runtime.ttsModel,
              runtime.content.pricing,
            ),
          },
        },
        origin: "server",
      });
      return new Response(new Blob([pcm]), { headers: HEADERS });
    }

    if (!runtime.apiKey) {
      return failure(
        503,
        "voice_unavailable",
        "Speech needs OPENAI_API_KEY in the server environment",
      );
    }
    const upstream = await requestSpeech({
      apiKey: runtime.apiKey,
      model: runtime.ttsModel,
      voice: runtime.content.voice.tts.voice,
      text,
    });
    const recordUsage = async (bytes: number): Promise<void> => {
      const audioSeconds = pcmDurationSeconds(bytes);
      try {
        await runtime.store.append(id, {
          type: "provider_event",
          payload: {
            kind: "usage",
            detail: { stage: "speech", model: runtime.ttsModel, audioSeconds },
            usage: {
              audioSeconds,
              costUsd: costOf(
                { audioSeconds },
                runtime.ttsModel,
                runtime.content.pricing,
              ),
            },
          },
          origin: "server",
        });
      } catch {
        // The audio already reached the candidate; a ledger miss is diagnostic
        // only and must not truncate playback.
      }
    };
    if (!upstream.body) {
      const bytes = await upstream.arrayBuffer();
      await recordUsage(bytes.byteLength);
      return new Response(bytes, { headers: HEADERS });
    }
    let counted = 0;
    let recorded = false;
    const record = async (): Promise<void> => {
      if (recorded) return;
      recorded = true;
      await recordUsage(counted);
    };
    // The Streams runtime calls `cancel` on barge-in, but the TS lib omits it.
    const transformer: Transformer<Uint8Array, Uint8Array> & {
      cancel: () => Promise<void>;
    } = {
      transform(chunk, controller) {
        counted += chunk.byteLength;
        controller.enqueue(chunk);
      },
      async flush() {
        await record();
      },
      async cancel() {
        // A barge-in cancels the stream, so flush never runs. The audio that
        // was generated is still billed, so record it here.
        await record();
      },
    };
    const stream = upstream.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>(transformer),
    );
    return new Response(stream, { headers: HEADERS });
  } catch (error) {
    if (error instanceof SpeechProviderError) {
      return failure(error.status, error.code, error.message);
    }
    return toResponse(error);
  }
}
