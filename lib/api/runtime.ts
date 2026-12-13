/** The process-wide ledger store, content bundle and turn engine for API routes. */
import { loadEnv } from "@/lib/env";
import { createLogger } from "@/lib/logger";
import { pricingWarning } from "@/lib/interview/budget";
import { loadContent, type ContentBundle } from "@/lib/interview/content";
import { createEngine, type Engine } from "@/lib/interview/engine";
import type { TextModel } from "@/lib/interview/types";
import { LedgerStore } from "@/lib/interview/store";
import {
  createTextModel,
  DEFAULT_DECISION_MODEL,
  DEFAULT_EVALUATOR_MODEL,
} from "@/lib/providers/text";
import { createHeuristicBrain } from "@/lib/providers/mock-brain";
import { createMockEvaluator } from "@/lib/providers/mock-evaluator";

export interface Runtime {
  content: ContentBundle;
  store: LedgerStore;
  engine: Engine;
  evaluator: TextModel;
  sessionBudgetUsd: number;
  dailyBudgetUsd: number;
  transcribeModel: string;
  ttsModel: string;
  apiKey: string | null;
  decisionModel: string;
  evaluatorModel: string;
  providerMode: "live" | "mock";
}

let runtime: Runtime | null = null;

export function getRuntime(): Runtime {
  if (runtime) return runtime;
  const content = loadContent();
  const env = loadEnv();
  const store = new LedgerStore({
    // Test-only override so e2e never touches a real data/ directory.
    dir: process.env.LAB_DATA_DIR,
    leaseS: content.policy.leaseS,
    recoveryPauseS: content.policy.recoveryPauseS,
  });
  const decisionModel = env.DECISION_MODEL ?? DEFAULT_DECISION_MODEL;
  const evaluatorModel = env.EVALUATOR_MODEL ?? DEFAULT_EVALUATOR_MODEL;
  const brain =
    env.PROVIDER_MODE === "mock"
      ? createHeuristicBrain()
      : createTextModel({
          provider: "openai",
          model: decisionModel,
          role: "decision",
          apiKey: env.OPENAI_API_KEY,
        });
  const evaluator =
    env.PROVIDER_MODE === "mock"
      ? createMockEvaluator()
      : createTextModel({
          provider: "openai",
          model: evaluatorModel,
          role: "evaluator",
          apiKey: env.OPENAI_API_KEY,
        });
  const engine = createEngine({
    content,
    store,
    brain,
    budget: {
      sessionBudgetUsd: env.SESSION_BUDGET_USD,
      reserveUsd: content.pricing.evaluatorReserveUsd,
    },
  });
  const warning = pricingWarning(content.pricing, new Date());
  if (warning !== null) {
    createLogger().warn("pricing_stale", { message: warning });
  }
  runtime = {
    content,
    store,
    engine,
    evaluator,
    sessionBudgetUsd: env.SESSION_BUDGET_USD,
    dailyBudgetUsd: env.DAILY_BUDGET_USD,
    transcribeModel: env.TRANSCRIBE_MODEL,
    ttsModel: env.TTS_MODEL,
    apiKey: env.OPENAI_API_KEY ?? null,
    decisionModel,
    evaluatorModel,
    providerMode: env.PROVIDER_MODE,
  };
  return runtime;
}

/** Test hook: drops the cached runtime between tests. */
export function resetRuntime(): void {
  runtime = null;
}

/** Test hook: installs a runtime built against a temp ledger directory. */
export function setRuntimeForTests(next: Runtime | null): void {
  runtime = next;
}
