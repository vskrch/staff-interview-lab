/**
 * Text-to-speech provider for the Mouth (SPEC §9). The server proxies PCM audio
 * so the browser never holds the API key and can play chunks as they arrive.
 */
export const SPEECH_URL = "https://api.openai.com/v1/audio/speech";
export const PCM_SAMPLE_RATE = 24_000;

export class SpeechProviderError extends Error {
  constructor(
    public readonly code: "model_not_found" | "unauthorized" | "provider_error",
    message: string,
    public readonly status = 502,
  ) {
    super(message);
    this.name = "SpeechProviderError";
  }
}

export interface SpeechInput {
  apiKey: string;
  model: string;
  voice: string;
  text: string;
  fetchImpl?: typeof fetch;
}

/** The documented body for `POST /v1/audio/speech` with streamed PCM. */
export function speechBody(
  model: string,
  voice: string,
  text: string,
): Record<string, unknown> {
  return {
    model,
    voice,
    input: text,
    response_format: "pcm",
    stream_format: "audio",
  };
}

export async function requestSpeech(input: SpeechInput): Promise<Response> {
  const doFetch = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(SPEECH_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(speechBody(input.model, input.voice, input.text)),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new SpeechProviderError(
      "provider_error",
      `Cannot reach the speech provider: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!response.ok) {
    const text = await response.text();
    if (/model/i.test(text)) {
      throw new SpeechProviderError(
        "model_not_found",
        `The speech model ${input.model} is not available. Set TTS_MODEL to a supported model.`,
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new SpeechProviderError(
        "unauthorized",
        "The speech provider rejected the API key. Check OPENAI_API_KEY.",
      );
    }
    throw new SpeechProviderError(
      "provider_error",
      `The speech provider failed with ${String(response.status)}.`,
    );
  }
  return response;
}

/**
 * Deterministic mock PCM: a quiet 440 Hz tone, 0.3 s per word, clamped to
 * 0.5-3 s at 24 kHz mono 16-bit. No network and no audio is persisted.
 */
export function mockSpeechPcm(text: string): Uint8Array<ArrayBuffer> {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const seconds = Math.min(3, Math.max(0.5, words * 0.3));
  const samples = Math.round(seconds * PCM_SAMPLE_RATE);
  const bytes = new Uint8Array(samples * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples; i += 1) {
    const value = Math.round(
      Math.sin((2 * Math.PI * 440 * i) / PCM_SAMPLE_RATE) * 0.08 * 32767,
    );
    view.setInt16(i * 2, value, true);
  }
  return bytes;
}

/** Duration of 16-bit mono PCM at 24 kHz. */
export function pcmDurationSeconds(byteLength: number): number {
  return byteLength / 2 / PCM_SAMPLE_RATE;
}
