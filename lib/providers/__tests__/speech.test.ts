/** @jest-environment node */
import {
  PCM_SAMPLE_RATE,
  SpeechProviderError,
  mockSpeechPcm,
  pcmDurationSeconds,
  requestSpeech,
  speechBody,
} from "../speech";

describe("speechBody", () => {
  it("asks for streamed PCM with the documented fields and no instructions", () => {
    const body = speechBody("gpt-4o-mini-tts", "cedar", "Hello there.");
    expect(body).toEqual({
      model: "gpt-4o-mini-tts",
      voice: "cedar",
      input: "Hello there.",
      response_format: "pcm",
      stream_format: "audio",
    });
    expect(body).not.toHaveProperty("instructions");
  });
});

describe("mockSpeechPcm", () => {
  it("is deterministic and scales with word count", () => {
    const short = mockSpeechPcm("one two");
    const long = mockSpeechPcm("one two three four five");
    expect(short.byteLength).toBeGreaterThan(0);
    expect(long.byteLength).toBeGreaterThan(short.byteLength);
    expect(
      Buffer.from(short).equals(Buffer.from(mockSpeechPcm("one two"))),
    ).toBe(true);
    expect(short.byteLength % 2).toBe(0);
  });

  it("reports its duration at 24 kHz mono 16-bit", () => {
    const pcm = mockSpeechPcm("one");
    expect(pcmDurationSeconds(pcm.byteLength)).toBeCloseTo(0.5, 6);
    expect(PCM_SAMPLE_RATE).toBe(24_000);
  });
});

describe("requestSpeech", () => {
  it("posts the body with the bearer key", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = ((url: string | URL | Request, init?: RequestInit) => {
      const href =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      calls.push({ url: href, init: init ?? {} });
      return Promise.resolve(new Response(new Uint8Array([1, 2, 3])));
    }) as typeof fetch;
    const response = await requestSpeech({
      apiKey: "sk-test",
      model: "gpt-4o-mini-tts",
      voice: "cedar",
      text: "Hello.",
      fetchImpl,
    });
    expect(response.status).toBe(200);
    const init = calls[0]!.init;
    const headers = (init.headers ?? {}) as Record<string, string>;
    expect(headers.authorization).toBe("Bearer sk-test");
    if (typeof init.body !== "string") throw new Error("expected a JSON body");
    const body = JSON.parse(init.body) as Record<string, unknown>;
    expect(body.response_format).toBe("pcm");
    expect(body.stream_format).toBe("audio");
    expect(body).not.toHaveProperty("instructions");
  });

  it("names TTS_MODEL when the model is missing", async () => {
    const fetchImpl = (() =>
      Promise.resolve(
        new Response("model not found", { status: 404 }),
      )) as typeof fetch;
    await expect(
      requestSpeech({
        apiKey: "k",
        model: "gone",
        voice: "cedar",
        text: "hi",
        fetchImpl,
      }),
    ).rejects.toThrow(/TTS_MODEL/);
    await expect(
      requestSpeech({
        apiKey: "k",
        model: "gone",
        voice: "cedar",
        text: "hi",
        fetchImpl,
      }),
    ).rejects.toBeInstanceOf(SpeechProviderError);
  });

  it("reports an unauthorized key", async () => {
    const fetchImpl = (() =>
      Promise.resolve(new Response("nope", { status: 401 }))) as typeof fetch;
    await expect(
      requestSpeech({
        apiKey: "k",
        model: "m",
        voice: "cedar",
        text: "hi",
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: "unauthorized" });
  });
});
