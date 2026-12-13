/**
 * Contract tests for the TextModel adapters (PLAN T7a).
 *
 * Request and response fixtures follow the official Responses API docs:
 * https://developers.openai.com/api/docs/guides/structured-outputs
 * (structured outputs use `text.format` with `type: "json_schema"` and
 * `strict: true`; usage comes from `usage.input_tokens`, `usage.output_tokens`
 * and `usage.input_tokens_details.cached_tokens`).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ChatMessage } from "@/lib/interview/types";
import {
  createMockTextModel,
  createTextModel,
  DEFAULT_DECISION_MODEL,
  DEFAULT_EVALUATOR_MODEL,
  estimateCostUsd,
  loadPricing,
  type ResponsesClient,
  type ResponsesRequest,
  type ResponsesResponse,
} from "../text";

const repoRoot = path.resolve(__dirname, "../../..");
const schema: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["action", "utterance"],
  properties: {
    action: { type: "string" },
    utterance: { type: "string" },
  },
};

const messages: ChatMessage[] = [
  { role: "system", content: "You are a demanding system design interviewer." },
  {
    role: "user",
    content:
      "<transcript>\n[c1] candidate: Start with requirements.\n</transcript>",
  },
];

const decision = { action: "wait", utterance: "" };

function responseFixture(
  text: string = JSON.stringify(decision),
): ResponsesResponse {
  return {
    output: [
      { type: "reasoning", content: [] },
      {
        type: "message",
        content: [{ type: "output_text", text }],
      },
    ],
    output_text: text,
    usage: {
      input_tokens: 1200,
      output_tokens: 300,
      input_tokens_details: { cached_tokens: 200 },
    },
  };
}

interface CapturedCall {
  body: ResponsesRequest;
  options?: { signal?: AbortSignal };
}

function fakeClient(
  handler: (
    body: ResponsesRequest,
    options?: { signal?: AbortSignal },
  ) => Promise<ResponsesResponse>,
): { client: ResponsesClient; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  return {
    calls,
    client: {
      responses: {
        create(body, options) {
          calls.push(options === undefined ? { body } : { body, options });
          return handler(body, options);
        },
      },
    },
  };
}

const request = {
  schema,
  schemaName: "turn_decision",
  messages,
  timeoutMs: 8_000,
};

describe("openai TextModel", () => {
  it("sends the documented structured-output request body", async () => {
    const { client, calls } = fakeClient(() =>
      Promise.resolve(responseFixture()),
    );
    const model = createTextModel({
      provider: "openai",
      model: DEFAULT_DECISION_MODEL,
      role: "decision",
      client,
    });

    const result = await model.generateObject(request);

    expect(model.name).toBe(DEFAULT_DECISION_MODEL);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({
      model: DEFAULT_DECISION_MODEL,
      input: [
        { role: "system", content: messages[0]!.content },
        { role: "user", content: messages[1]!.content },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "turn_decision",
          schema,
          strict: true,
        },
      },
    });
    expect(result.object).toEqual(decision);
  });

  it("parses the documented response into usage with a priced cost", async () => {
    const { client } = fakeClient(() => Promise.resolve(responseFixture()));
    const model = createTextModel({
      provider: "openai",
      model: DEFAULT_DECISION_MODEL,
      role: "decision",
      client,
    });

    const { object, usage } = await model.generateObject(request);

    expect(object).toEqual(decision);
    expect(usage.inputTokens).toBe(1200);
    expect(usage.outputTokens).toBe(300);
    expect(usage.cachedInputTokens).toBe(200);
    // 1000 uncached at $1/1M + 200 cached at $0.05/1M + 300 out at $5/1M.
    expect(usage.costUsd).toBeCloseTo(0.00251, 8);
  });

  it("forwards maxOutputTokens as max_output_tokens", async () => {
    const { client, calls } = fakeClient(() =>
      Promise.resolve(responseFixture()),
    );
    const model = createTextModel({
      provider: "openai",
      model: DEFAULT_EVALUATOR_MODEL,
      role: "evaluator",
      client,
    });

    await model.generateObject({ ...request, maxOutputTokens: 512 });

    expect(calls[0]!.body.max_output_tokens).toBe(512);
  });

  it("enforces the timeout with AbortSignal.timeout", async () => {
    const { client, calls } = fakeClient(
      (_body, options) =>
        new Promise<ResponsesResponse>((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "TimeoutError";
            reject(error);
          });
        }),
    );
    const model = createTextModel({
      provider: "openai",
      model: DEFAULT_DECISION_MODEL,
      role: "decision",
      client,
    });

    await expect(
      model.generateObject({ ...request, timeoutMs: 10 }),
    ).rejects.toThrow(/timed out after 10 ms/);
    expect(calls).toHaveLength(1);
  });

  it("retries once on 429 and succeeds", async () => {
    let attempt = 0;
    const { client, calls } = fakeClient(() => {
      attempt += 1;
      if (attempt === 1) {
        const error = Object.assign(new Error("rate limited"), { status: 429 });
        return Promise.reject(error);
      }
      return Promise.resolve(responseFixture());
    });
    const sleep = jest.fn(() => Promise.resolve());
    const model = createTextModel({
      provider: "openai",
      model: DEFAULT_DECISION_MODEL,
      role: "decision",
      client,
      retryDelayMs: 5,
      sleep,
    });

    const result = await model.generateObject(request);

    expect(result.object).toEqual(decision);
    expect(calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(5);
  });

  it("gives up after one retry on 5xx", async () => {
    const { client, calls } = fakeClient(() =>
      Promise.reject(Object.assign(new Error("server error"), { status: 503 })),
    );
    const model = createTextModel({
      provider: "openai",
      model: DEFAULT_DECISION_MODEL,
      role: "decision",
      client,
      sleep: () => Promise.resolve(),
    });

    await expect(model.generateObject(request)).rejects.toThrow("server error");
    expect(calls).toHaveLength(2);
  });

  it.each([
    ["decision", DEFAULT_DECISION_MODEL, "DECISION_MODEL"],
    ["evaluator", "retired-evaluator", "EVALUATOR_MODEL"],
  ] as const)(
    "names the env var and model id on a model_not_found (%s)",
    async (role, modelId, envVar) => {
      const { client, calls } = fakeClient(() =>
        Promise.reject(
          Object.assign(new Error("model not found"), {
            status: 404,
            code: "model_not_found",
          }),
        ),
      );
      const model = createTextModel({
        provider: "openai",
        model: modelId,
        role,
        client,
        sleep: () => Promise.resolve(),
      });

      const error = await model
        .generateObject(request)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(envVar);
      expect((error as Error).message).toContain(modelId);
      expect(calls).toHaveLength(1);
    },
  );

  it("rejects invalid JSON and non-object output with clear errors", async () => {
    for (const [text, pattern] of [
      ["not-json", /invalid JSON/],
      ["[]", /an array/],
      ["null", /null/],
    ] as const) {
      const { client } = fakeClient(() =>
        Promise.resolve(responseFixture(text)),
      );
      const model = createTextModel({
        provider: "openai",
        model: DEFAULT_DECISION_MODEL,
        role: "decision",
        client,
      });
      await expect(model.generateObject(request)).rejects.toThrow(pattern);
    }
  });

  it("rejects a response with no output text", async () => {
    const { client } = fakeClient(() => Promise.resolve({ output: [] }));
    const model = createTextModel({
      provider: "openai",
      model: DEFAULT_DECISION_MODEL,
      role: "decision",
      client,
    });
    await expect(model.generateObject(request)).rejects.toThrow(
      /returned no output text/,
    );
  });

  it("throws when the model has no price entry", async () => {
    const { client } = fakeClient(() => Promise.resolve(responseFixture()));
    const model = createTextModel({
      provider: "openai",
      model: "unpriced-model",
      role: "decision",
      client,
      prices: {},
    });
    await expect(model.generateObject(request)).rejects.toThrow(
      /No price entry for model "unpriced-model"/,
    );
  });
});

describe("pricing from content/pricing.json", () => {
  const pricing = JSON.parse(
    readFileSync(path.join(repoRoot, "content", "pricing.json"), "utf8"),
  ) as { models: Record<string, unknown> };
  const prices = loadPricing();

  it("reads the same model ids as the content file", () => {
    expect(Object.keys(prices).sort()).toEqual(
      Object.keys(pricing.models).sort(),
    );
  });

  it("prices input, cached input and output per model id", () => {
    expect(
      estimateCostUsd(
        "gpt-6.2-sol",
        { inputTokens: 1_000_000, outputTokens: 1_000_000 },
        prices,
      ),
    ).toBeCloseTo(12, 8);
    expect(
      estimateCostUsd(
        "gpt-6.1-terra",
        {
          inputTokens: 1_000_000,
          cachedInputTokens: 1_000_000,
          outputTokens: 0,
        },
        prices,
      ),
    ).toBeCloseTo(0.05, 8);
  });

  it("prices audio when a usage carries audio seconds", () => {
    expect(
      estimateCostUsd("gpt-live-transcribe", { audioSeconds: 120 }, prices),
    ).toBeCloseTo(0.034, 8);
  });

  it("throws for an unknown model", () => {
    expect(() => estimateCostUsd("no-such-model", {}, prices)).toThrow(
      /No price entry/,
    );
  });
});

describe("mock TextModel", () => {
  it("returns queued objects in order and records calls", async () => {
    const mock = createMockTextModel([{ action: "wait" }, { action: "probe" }]);

    await expect(mock.generateObject(request)).resolves.toEqual({
      object: { action: "wait" },
      usage: { costUsd: 0 },
    });
    await expect(mock.generateObject(request)).resolves.toEqual({
      object: { action: "probe" },
      usage: { costUsd: 0 },
    });

    expect(mock.calls).toHaveLength(2);
    expect(mock.calls[0]).toMatchObject({
      schemaName: "turn_decision",
      timeoutMs: 8_000,
      messages,
    });
  });

  it("fails clearly when the script runs out", async () => {
    const mock = createMockTextModel([]);
    await expect(mock.generateObject(request)).rejects.toThrow(
      /ran out of scripted responses/,
    );
  });

  it("is reachable through createTextModel with provider mock", async () => {
    const model = createTextModel({
      provider: "mock",
      model: "mock-decision",
      script: [{ action: "clarify" }],
    });
    expect(model.name).toBe("mock-decision");
    await expect(model.generateObject(request)).resolves.toEqual({
      object: { action: "clarify" },
      usage: { costUsd: 0 },
    });
  });
});
