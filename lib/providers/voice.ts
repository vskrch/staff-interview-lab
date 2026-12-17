/**
 * Transcription token minting for the Ears (SPEC §9). The browser never sees
 * the long-lived API key: it receives a short-lived client secret and uses it
 * as the WebRTC bearer token.
 */
export interface TranscriptionToken {
  value: string;
  expiresAt: string | null;
  model: string;
}

export class VoiceProviderError extends Error {
  constructor(
    public readonly code: "model_not_found" | "unauthorized" | "provider_error",
    message: string,
    public readonly status = 502,
  ) {
    super(message);
    this.name = "VoiceProviderError";
  }
}

export interface MintTokenInput {
  apiKey: string;
  model: string;
  keywords: readonly string[];
  fetchImpl?: typeof fetch;
}

interface ClientSecretsResponse {
  value?: unknown;
  expires_at?: unknown;
  session?: { model?: unknown };
}

export const TRANSCRIPTION_URL =
  "https://api.openai.com/v1/realtime/client_secrets";

/** Request body for `POST /v1/realtime/client_secrets` (transcription). */
export function transcriptionSessionBody(
  model: string,
  keywords: readonly string[],
): Record<string, unknown> {
  return {
    session: {
      type: "transcription",
      audio: {
        input: {
          transcription: {
            model,
            ...(keywords.length > 0 ? { keywords: [...keywords] } : {}),
          },
        },
      },
    },
  };
}

export async function mintTranscriptionToken(
  input: MintTokenInput,
): Promise<TranscriptionToken> {
  const doFetch = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(TRANSCRIPTION_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(
        transcriptionSessionBody(input.model, input.keywords),
      ),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw new VoiceProviderError(
      "provider_error",
      `Cannot reach the transcription provider: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const text = await response.text();
  if (!response.ok) {
    const missing = response.status === 404 || /model/i.test(text);
    if (missing && /model/i.test(text)) {
      throw new VoiceProviderError(
        "model_not_found",
        `The transcription model ${input.model} is not available. Set TRANSCRIBE_MODEL to a supported model.`,
        502,
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new VoiceProviderError(
        "unauthorized",
        "The transcription provider rejected the API key. Check OPENAI_API_KEY.",
        502,
      );
    }
    throw new VoiceProviderError(
      "provider_error",
      `The transcription provider failed with ${String(response.status)}.`,
    );
  }
  let parsed: ClientSecretsResponse;
  try {
    parsed = JSON.parse(text) as ClientSecretsResponse;
  } catch {
    throw new VoiceProviderError("provider_error", "Invalid token response.");
  }
  const value = parsed.value;
  if (typeof value !== "string" || value === "") {
    throw new VoiceProviderError(
      "provider_error",
      "The transcription provider returned no client secret.",
    );
  }
  // The GA response carries top-level `value` and Unix-seconds `expires_at`
  // (checked against the official realtime transcription guide 2026-12-16).
  const expiresAt =
    typeof parsed.expires_at === "number" && Number.isFinite(parsed.expires_at)
      ? new Date(parsed.expires_at * 1000).toISOString()
      : null;
  return {
    value,
    expiresAt,
    model: input.model,
  };
}
