/**
 * TextModel adapters (SPEC §3, §10, §12). Server only.
 *
 * The `openai` implementation uses the Responses API with a strict JSON schema
 * (`text.format`), a per-attempt `AbortSignal.timeout(timeoutMs)`, and one retry
 * on 429/5xx. Prices come from `content/pricing.json`, so every call returns a
 * `usage.costUsd`. A model-not-found response names the env var to change (TD-4).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatMessage, TextModel, Usage } from "@/lib/interview/types";

/** SPEC §12 model defaults, chosen at T7a from the official models page. */
export const DEFAULT_DECISION_MODEL = "gpt-6.1-terra";
export const DEFAULT_EVALUATOR_MODEL = "gpt-6.2-sol";

export type TextModelRole = "decision" | "evaluator";

const ENV_VAR_FOR_ROLE: Record<TextModelRole, string> = {
  decision: "DECISION_MODEL",
  evaluator: "EVALUATOR_MODEL",
};

/** The subset of `content/pricing.json` this adapter charges against. */
export interface ModelPrice {
  inputPer1M?: number;
  outputPer1M?: number;
  cachedInputPer1M?: number;
  audioPerMin?: number;
}

export interface PricingFile {
  models: Record<string, ModelPrice>;
}

const pricingCache = new Map<string, Record<string, ModelPrice>>();

/** Load per-model prices by model id, keyed by the file path. */
export function loadPricing(
  path: string = join(process.cwd(), "content", "pricing.json"),
): Record<string, ModelPrice> {
  const cached = pricingCache.get(path);
  if (cached) return cached;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new Error(
      `Cannot read pricing file ${path}: ${(error as Error).message}`,
    );
  }
  const models = (parsed as Partial<PricingFile> | null)?.models;
  if (!models || typeof models !== "object") {
    throw new Error(`Pricing file ${path} has no models object`);
  }
  pricingCache.set(path, models);
  return models;
}

/** Estimated USD for one call. Throws when the model has no price entry. */
export function estimateCostUsd(
  model: string,
  usage: Omit<Usage, "costUsd">,
  prices: Record<string, ModelPrice> = loadPricing(),
): number {
  const price = prices[model];
  if (!price) {
    throw new Error(
      `No price entry for model "${model}" in content/pricing.json; add one with its source and checked date.`,
    );
  }
  const input = usage.inputTokens ?? 0;
  const cached = Math.min(Math.max(usage.cachedInputTokens ?? 0, 0), input);
  const output = usage.outputTokens ?? 0;
  const audioSeconds = usage.audioSeconds ?? 0;
  const uncached = Math.max(input - cached, 0);
  const cost =
    (uncached / 1_000_000) * (price.inputPer1M ?? 0) +
    (cached / 1_000_000) * (price.cachedInputPer1M ?? price.inputPer1M ?? 0) +
    (output / 1_000_000) * (price.outputPer1M ?? 0) +
    (audioSeconds / 60) * (price.audioPerMin ?? 0);
  // Eight decimals keeps the ledger stable without losing sub-cent precision.
  return Math.round(cost * 1e8) / 1e8;
}

export interface ResponsesRequest {
  model: string;
  input: { role: ChatMessage["role"]; content: string }[];
  text: {
    format: {
      type: "json_schema";
      name: string;
      schema: Record<string, unknown>;
      strict: true;
    };
  };
  max_output_tokens?: number;
}

export interface ResponsesContentPart {
  type?: string;
  text?: string;
}

export interface ResponsesOutputItem {
  type?: string;
  content?: ResponsesContentPart[];
}

export interface ResponsesResponse {
  output?: ResponsesOutputItem[];
  output_text?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
  };
}

/** The slice of the OpenAI client this adapter calls, so tests can inject one. */
export interface ResponsesClient {
  responses: {
    create(
      body: ResponsesRequest,
      options?: { signal?: AbortSignal },
    ): Promise<ResponsesResponse>;
  };
}

export interface OpenAITextModelConfig {
  provider: "openai";
  model: string;
  role: TextModelRole;
  /** Injected for contract tests; otherwise built from the key. */
  client?: ResponsesClient;
  apiKey?: string;
  retryDelayMs?: number;
  sleep?: (delayMs: number) => Promise<void>;
  prices?: Record<string, ModelPrice>;
}

export interface MockTextModelConfig {
  provider: "mock";
  model?: string;
  role?: TextModelRole;
  script?: readonly unknown[];
}

export type CreateTextModelConfig = OpenAITextModelConfig | MockTextModelConfig;

export interface TextModelCall {
  schema: Record<string, unknown>;
  schemaName: string;
  messages: ChatMessage[];
  maxOutputTokens?: number;
  timeoutMs: number;
}

export interface MockTextModel extends TextModel {
  readonly calls: TextModelCall[];
}

/** Scripted TextModel: returns the queued objects in order and records calls. */
export function createMockTextModel(
  script: readonly unknown[] = [],
  name = "mock",
): MockTextModel {
  const queue = [...script];
  const calls: TextModelCall[] = [];
  return {
    name,
    calls,
    generateObject(input): Promise<{ object: unknown; usage: Usage }> {
      calls.push({
        schema: input.schema,
        schemaName: input.schemaName,
        messages: input.messages.map((m) => ({ ...m })),
        maxOutputTokens: input.maxOutputTokens,
        timeoutMs: input.timeoutMs,
      });
      if (queue.length === 0) {
        return Promise.reject(
          new Error(
            `Mock text model "${name}" ran out of scripted responses after ${String(calls.length)} calls.`,
          ),
        );
      }
      return Promise.resolve({ object: queue.shift(), usage: { costUsd: 0 } });
    },
  };
}

export function createTextModel(config: CreateTextModelConfig): TextModel {
  if (config.provider === "mock") {
    return createMockTextModel(config.script ?? [], config.model ?? "mock");
  }
  return createOpenAITextModel(config);
}

function createOpenAITextModel(config: OpenAITextModelConfig): TextModel {
  const { model, role } = config;
  const sleep =
    config.sleep ??
    ((delayMs: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, delayMs);
      }));
  const retryDelayMs = config.retryDelayMs ?? 250;

  let client = config.client;
  const getClient = async (): Promise<ResponsesClient> => {
    if (client) return client;
    // Loaded lazily so tests that inject a client (and the jsdom test env) never
    // evaluate the SDK, whose module scope assumes fetch/Response exist.
    const { default: OpenAI } = await import("openai");
    // The SDK reads the key from the argument; it is never logged or returned.
    client = new OpenAI({
      apiKey: config.apiKey ?? process.env.OPENAI_API_KEY,
    });
    return client;
  };

  return {
    name: model,
    async generateObject(input): Promise<{ object: unknown; usage: Usage }> {
      const body: ResponsesRequest = {
        model,
        input: input.messages.map((m) => ({
          role: m.role,
          content: m.content,
        })),
        text: {
          format: {
            type: "json_schema",
            name: input.schemaName,
            schema: input.schema,
            strict: true,
          },
        },
      };
      if (input.maxOutputTokens !== undefined) {
        body.max_output_tokens = input.maxOutputTokens;
      }

      let response: ResponsesResponse | undefined;
      for (let attempt = 0; response === undefined; attempt += 1) {
        const signal = AbortSignal.timeout(input.timeoutMs);
        try {
          const responses = await getClient();
          response = await responses.responses.create(body, { signal });
        } catch (error) {
          const notFound = modelNotFoundError(error, model, role);
          if (notFound) throw notFound;
          if (isAbort(error, signal)) {
            throw new Error(
              `Text model "${model}" timed out after ${String(input.timeoutMs)} ms.`,
            );
          }
          if (attempt === 0 && isRetryable(error)) {
            await sleep(retryDelayMs);
            continue;
          }
          throw error instanceof Error ? error : new Error(String(error));
        }
      }

      const text = extractOutputText(response, model);
      const object = parseObject(text, model, input.schemaName);
      const prices = config.prices ?? loadPricing();
      return { object, usage: usageFromResponse(response, model, prices) };
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function errorStatus(error: unknown): number | undefined {
  const status = asRecord(error)?.status;
  return typeof status === "number" ? status : undefined;
}

function errorCode(error: unknown): string | undefined {
  const code = asRecord(error)?.code;
  return typeof code === "string" ? code : undefined;
}

function modelNotFoundError(
  error: unknown,
  model: string,
  role: TextModelRole,
): Error | null {
  const status = errorStatus(error);
  const code = errorCode(error);
  if (status !== 404 && code !== "model_not_found") return null;
  const envVar = ENV_VAR_FOR_ROLE[role];
  return new Error(
    `Model "${model}" was not found (${String(code ?? status)}). Change ${envVar} in .env.local to a model the account can serve.`,
  );
}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  if (!(error instanceof Error)) return false;
  return (
    error.name === "AbortError" ||
    error.name === "TimeoutError" ||
    error.name === "APIUserAbortError"
  );
}

function isRetryable(error: unknown): boolean {
  const status = errorStatus(error);
  return status === 429 || (status !== undefined && status >= 500);
}

function extractOutputText(response: ResponsesResponse, model: string): string {
  for (const item of response.output ?? []) {
    for (const part of item.content ?? []) {
      if (
        typeof part.text === "string" &&
        (part.type === undefined || part.type === "output_text")
      ) {
        return part.text;
      }
    }
  }
  if (typeof response.output_text === "string" && response.output_text !== "") {
    return response.output_text;
  }
  throw new Error(`Text model "${model}" returned no output text.`);
}

function parseObject(
  text: string,
  model: string,
  schemaName: string,
): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error(
      `Text model "${model}" returned invalid JSON for schema "${schemaName}".`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    const kind = Array.isArray(parsed)
      ? "an array"
      : parsed === null
        ? "null"
        : typeof parsed;
    throw new Error(
      `Text model "${model}" returned ${kind} for schema "${schemaName}"; expected a JSON object.`,
    );
  }
  return parsed as Record<string, unknown>;
}

function usageFromResponse(
  response: ResponsesResponse,
  model: string,
  prices: Record<string, ModelPrice>,
): Usage {
  const raw = response.usage;
  const partial: Omit<Usage, "costUsd"> = {
    ...(raw?.input_tokens !== undefined
      ? { inputTokens: raw.input_tokens }
      : {}),
    ...(raw?.output_tokens !== undefined
      ? { outputTokens: raw.output_tokens }
      : {}),
    ...(raw?.input_tokens_details?.cached_tokens !== undefined
      ? { cachedInputTokens: raw.input_tokens_details.cached_tokens }
      : {}),
  };
  return { ...partial, costUsd: estimateCostUsd(model, partial, prices) };
}
