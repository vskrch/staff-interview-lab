/** @jest-environment node */
import {
  TRANSCRIPTION_URL,
  VoiceProviderError,
  mintTranscriptionToken,
  transcriptionSessionBody,
} from "../voice";

const ok = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

describe("transcriptionSessionBody", () => {
  it("asks for a transcription session with the model and keywords", () => {
    const body = transcriptionSessionBody("gpt-live-transcribe", [
      "webhook",
      "dedupe",
    ]) as {
      session: {
        type: string;
        audio: {
          input: { transcription: { model: string; keywords: string[] } };
        };
      };
    };
    expect(body.session.type).toBe("transcription");
    expect(body.session.audio.input.transcription.model).toBe(
      "gpt-live-transcribe",
    );
    expect(body.session.audio.input.transcription.keywords).toEqual([
      "webhook",
      "dedupe",
    ]);
  });

  it("omits keywords when there are none", () => {
    const body = transcriptionSessionBody("m", []) as {
      session: { audio: { input: { transcription: Record<string, unknown> } } };
    };
    expect(body.session.audio.input.transcription).not.toHaveProperty(
      "keywords",
    );
  });
});

describe("mintTranscriptionToken", () => {
  it("posts to the client secrets endpoint and returns the secret", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = ((url: string | URL | Request, init?: RequestInit) => {
      const href =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      calls.push({ url: href, init: init ?? {} });
      // Official GA response shape (docs/realtime-transcription, checked
      // 2026-12-16): { value, expires_at, session } with expires_at in seconds.
      return Promise.resolve(
        ok({
          value: "ek_test_secret",
          expires_at: 1797069600,
          session: {
            type: "transcription",
            audio: {
              input: {
                transcription: { model: "gpt-live-transcribe" },
              },
            },
          },
        }),
      );
    }) as typeof fetch;

    const token = await mintTranscriptionToken({
      apiKey: "sk-test-key",
      model: "gpt-live-transcribe",
      keywords: ["webhook"],
      fetchImpl,
    });

    expect(token.value).toBe("ek_test_secret");
    expect(token.expiresAt).toBe(new Date(1797069600 * 1000).toISOString());
    expect(token.model).toBe("gpt-live-transcribe");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(TRANSCRIPTION_URL);
    expect(calls[0]!.init.method).toBe("POST");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer sk-test-key");
    const sent = calls[0]!.init.body;
    if (typeof sent !== "string")
      throw new Error("expected a JSON string body");
    const body = JSON.parse(sent) as {
      session: { type: string; audio: { input: { transcription: unknown } } };
    };
    expect(body.session.type).toBe("transcription");
  });

  it("names TRANSCRIBE_MODEL when the model is missing", async () => {
    const fetchImpl = (() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ error: { message: "model_not_found" } }),
          {
            status: 404,
          },
        ),
      )) as typeof fetch;
    await expect(
      mintTranscriptionToken({
        apiKey: "k",
        model: "gone-model",
        keywords: [],
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: "model_not_found" });
    await expect(
      mintTranscriptionToken({
        apiKey: "k",
        model: "gone-model",
        keywords: [],
        fetchImpl,
      }),
    ).rejects.toThrow(/TRANSCRIBE_MODEL/);
  });

  it("reports an unauthorized key", async () => {
    const fetchImpl = (() =>
      Promise.resolve(
        new Response("unauthorized", { status: 401 }),
      )) as typeof fetch;
    await expect(
      mintTranscriptionToken({
        apiKey: "k",
        model: "m",
        keywords: [],
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: "unauthorized" });
  });

  it("rejects a response without a secret", async () => {
    const fetchImpl = (() =>
      Promise.resolve(ok({ session: {} }))) as typeof fetch;
    const error = await mintTranscriptionToken({
      apiKey: "k",
      model: "m",
      keywords: [],
      fetchImpl,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VoiceProviderError);
  });

  it("rejects the legacy nested client_secret shape", async () => {
    const fetchImpl = (() =>
      Promise.resolve(
        ok({
          client_secret: {
            value: "ek_legacy",
            expires_at: "2026-12-12T10:00:00Z",
          },
        }),
      )) as typeof fetch;
    await expect(
      mintTranscriptionToken({
        apiKey: "k",
        model: "m",
        keywords: [],
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: "provider_error" });
  });
});
