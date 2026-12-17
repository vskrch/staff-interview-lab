import { randomUUID } from "node:crypto";
import { getRuntime } from "@/lib/api/runtime";
import { parseSessionInput, cardTitle } from "@/lib/api/session";
import { asRecord, failure, json, readJson, toResponse } from "@/lib/api/http";
import { openingDecision } from "@/lib/interview/turn";
import { canStart } from "@/lib/interview/budget";
import { dailySpend } from "@/lib/interview/spend";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  try {
    const body = asRecord(await readJson(request));
    const { content, store, dailyBudgetUsd, sessionBudgetUsd } = getRuntime();
    const decision = canStart({
      dailySpendUsd: dailySpend(store, store.now()),
      dailyBudgetUsd,
      sessionBudgetUsd,
      reserveUsd: content.pricing.evaluatorReserveUsd,
    });
    if (!decision.allowed) {
      const sessionBudget = decision.reason === "session_budget";
      return failure(
        409,
        "budget_exhausted",
        sessionBudget
          ? "SESSION_BUDGET_USD is too low to cover the evaluator reserve. Raise SESSION_BUDGET_USD."
          : "Today's budget cannot cover a session. Raise DAILY_BUDGET_USD or wait for local midnight.",
        {
          scope: sessionBudget ? "session" : "daily",
          availableUsd: decision.availableUsd,
        },
      );
    }
    const parsed = parseSessionInput(content, {
      cardId: body.cardId,
      level: body.level,
      durationMin: body.durationMin,
      input: body.input,
      mode: body.mode,
      focus: body.focus,
    });
    const startedEventId = randomUUID();
    const opening = openingDecision({
      prompt: parsed.card.prompt,
      policy: content.policy,
      sessionStartedEventId: startedEventId,
      focus: parsed.config.focus,
    });
    const started = await store.create(parsed.config, opening, {
      startedEventId,
    });
    if (parsed.config.mode === "drill" && parsed.config.focus) {
      const phase = content.policy.drill.phaseFor[parsed.config.focus];
      if (phase !== undefined && phase !== started.phase) {
        await store.append(parsed.config.sessionId, {
          type: "phase_changed",
          payload: { from: started.phase, to: phase, reason: "decision" },
          origin: "server",
        });
      }
    }
    return json(
      { sessionId: parsed.config.sessionId, publicCard: parsed.card },
      201,
    );
  } catch (error) {
    return toResponse(error);
  }
}

export function GET(): Response {
  try {
    const { content, store } = getRuntime();
    const sessions = store.list().map((summary) => ({
      id: summary.sessionId,
      cardTitle: cardTitle(content, summary.config.cardId),
      level: summary.config.level,
      date: summary.startedAt,
      status: summary.status,
      overall: summary.overall,
    }));
    return json({ sessions });
  } catch (error) {
    if (error instanceof Error && error.message.includes("clientId")) {
      return failure(400, "invalid_request", error.message);
    }
    return toResponse(error);
  }
}
