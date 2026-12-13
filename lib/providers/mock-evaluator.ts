/**
 * Deterministic evaluator for PROVIDER_MODE=mock (never used in live mode).
 * Builds a rubric-shaped assessment from the transcript it is given, so the
 * debrief and its evidence links are exercised end to end without a model.
 */
import type { TextModel } from "@/lib/interview/types";

interface RawDimension {
  dimensionId: string;
  score: 2 | null;
  evidence: { eventId: string; quote: string }[];
  rationale: string;
  drill: string;
}

/** Quotes need at least `minQuoteWords`; two words is the floor in the rubric. */
function candidateTurns(text: string): { eventId: string; text: string }[] {
  return [...text.matchAll(/\[([0-9a-f-]{36})\] candidate: (.*)/g)].flatMap(
    (match) =>
      match[1] && match[2] ? [{ eventId: match[1], text: match[2] }] : [],
  );
}

function contradictions(
  text: string,
): { eventIds: string[]; repaired: boolean }[] {
  const raw = /<ledger>(\{[\s\S]*?\})<\/ledger>/.exec(text)?.[1];
  if (!raw) return [];
  try {
    const ledger = JSON.parse(raw) as {
      contradictions?: { eventIds?: unknown; repaired?: unknown }[];
    };
    return (ledger.contradictions ?? []).flatMap((item) =>
      Array.isArray(item.eventIds) &&
      item.eventIds.every((id): id is string => typeof id === "string")
        ? [{ eventIds: item.eventIds, repaired: item.repaired === true }]
        : [],
    );
  } catch {
    return [];
  }
}

function rubricIds(text: string): string[] {
  const raw = /<rubric>(\{[\s\S]*?\})<\/rubric>/.exec(text)?.[1];
  if (!raw) return [];
  try {
    const rubric = JSON.parse(raw) as {
      dimensions?: { id?: unknown }[];
    };
    return (rubric.dimensions ?? []).flatMap((dimension) =>
      typeof dimension.id === "string" ? [dimension.id] : [],
    );
  } catch {
    return [];
  }
}

const failedOnce = new Set<string>();

export function createMockEvaluator(): TextModel {
  return {
    name: "mock-evaluator",
    generateObject: ({ messages }) => {
      const text = messages.map((message) => message.content).join("\n");
      const stateJson =
        [...text.matchAll(/<state>(\{[\s\S]*?\})<\/state>/g)].at(-1)?.[1] ??
        "{}";
      const sessionId = stateJson;
      // Fault injection for the retry e2e: one failure per session, then the
      // retry succeeds. Only reachable through the mock provider.
      if (text.includes("[fail-assessor]") && !failedOnce.has(sessionId)) {
        failedOnce.add(sessionId);
        return Promise.reject(new Error("simulated evaluator outage"));
      }

      const turns = candidateTurns(text);
      const quote = turns.find(
        (turn) => turn.text.trim().split(/\s+/).length >= 2,
      );
      const allIds = rubricIds(text);
      let ids = allIds;
      try {
        const state = JSON.parse(stateJson) as {
          mode?: unknown;
          focus?: unknown;
        };
        if (
          state.mode === "drill" &&
          typeof state.focus === "string" &&
          allIds.includes("communication")
        ) {
          ids = [state.focus, "communication"].filter((id) =>
            allIds.includes(id),
          );
        }
      } catch {
        // Leave the full rubric when the state block is not JSON.
      }
      const dimensions: RawDimension[] = ids.map((dimensionId) => ({
        dimensionId,
        score: quote ? 2 : null,
        evidence: quote ? [{ eventId: quote.eventId, quote: quote.text }] : [],
        rationale: quote
          ? `The candidate described ${dimensionId.replaceAll("_", " ")} in their own words.`
          : "No evidence on this dimension in the transcript.",
        drill: `Re-do the ${dimensionId.replaceAll("_", " ")} pass on this scenario with one concrete number.`,
      }));

      return Promise.resolve({
        object: {
          dimensions,
          contradictions: contradictions(text),
          summary: quote
            ? "A coherent first pass with one concrete failure path. The next step is to quantify the limits."
            : "The session ended before enough evidence was recorded.",
        },
        usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      });
    },
  };
}
