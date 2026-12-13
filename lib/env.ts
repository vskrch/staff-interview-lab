/**
 * Server environment schema (SPEC §11, §12, PLAN T3).
 *
 * `loadEnv()` is called from server code at startup, never at import time, so
 * tests and scripts can pass their own source. A bad value throws an Error
 * that names the exact variable, and never echoes a secret's value.
 */
import { z } from "zod";

export type ProviderMode = "live" | "mock";

export type EnvSource = Record<string, string | undefined>;

/** Treat an empty `.env` line (`NAME=`) as "not set". */
const optionalText = z.preprocess(
  (value) =>
    typeof value === "string" && value.trim() === "" ? undefined : value,
  z.string().trim().min(1).optional(),
);

function positiveNumber(name: string, fallback: number) {
  return z.coerce
    .number({ invalid_type_error: `${name} must be a number` })
    .positive(`${name} must be greater than 0`)
    .default(fallback);
}

function nonNegativeNumber(name: string, fallback: number) {
  return z.coerce
    .number({ invalid_type_error: `${name} must be a number` })
    .min(0, `${name} must be 0 or more`)
    .default(fallback);
}

const envSchema = z
  .object({
    PROVIDER_MODE: z
      .enum(["live", "mock"], {
        errorMap: () => ({ message: "PROVIDER_MODE must be live or mock" }),
      })
      .default("live"),

    // Required in live mode only; see the refinement below.
    OPENAI_API_KEY: optionalText,
    DECISION_MODEL: optionalText,
    EVALUATOR_MODEL: optionalText,

    TRANSCRIBE_MODEL: z
      .string()
      .trim()
      .min(1, "TRANSCRIBE_MODEL must not be empty")
      .default("gpt-live-transcribe"),
    TTS_MODEL: z
      .string()
      .trim()
      .min(1, "TTS_MODEL must not be empty")
      .default("gpt-4o-mini-tts"),

    SESSION_BUDGET_USD: positiveNumber("SESSION_BUDGET_USD", 3),
    DAILY_BUDGET_USD: positiveNumber("DAILY_BUDGET_USD", 10),
    // 0 is the safe default: paid scripts refuse to run (SPEC §12, T13b).
    PAID_TESTS_BUDGET_USD: nonNegativeNumber("PAID_TESTS_BUDGET_USD", 0),
  })
  .superRefine((value, ctx) => {
    if (value.PROVIDER_MODE !== "live") return;

    if (value.OPENAI_API_KEY === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["OPENAI_API_KEY"],
        message:
          "OPENAI_API_KEY is required when PROVIDER_MODE=live. Set OPENAI_API_KEY in .env.local, or set PROVIDER_MODE=mock to run without a key.",
      });
    }
    if (value.DECISION_MODEL === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["DECISION_MODEL"],
        message:
          "DECISION_MODEL is required when PROVIDER_MODE=live. Set DECISION_MODEL in .env.local.",
      });
    }
    if (value.EVALUATOR_MODEL === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["EVALUATOR_MODEL"],
        message:
          "EVALUATOR_MODEL is required when PROVIDER_MODE=live. Set EVALUATOR_MODEL in .env.local.",
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

/**
 * Parse and validate the environment. Throws one Error listing every problem,
 * each prefixed with its variable name. Call this at startup, not at import.
 */
export function loadEnv(source: EnvSource = process.env): Env {
  const result = envSchema.safeParse(source);
  if (result.success) return result.data;

  const problems = result.error.issues.map(
    (issue) => `${issue.path.join(".") || "environment"}: ${issue.message}`,
  );
  throw new Error(
    `Invalid environment (${String(problems.length)}):\n${problems
      .map((problem) => `- ${problem}`)
      .join("\n")}`,
  );
}
