/** Scripted mock brain for PROVIDER_MODE=mock (never used in live mode). */
import type { TextModel } from "@/lib/interview/types";

const CANDIDATE_LINE =
  /\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\] candidate:/g;

/**
 * A deterministic, validator-clean mock: probe the latest candidate turn.
 * Utterance has no digits, leak phrases, praise or proposal; one question mark.
 */
export function createHeuristicBrain(): TextModel {
  return {
    name: "heuristic-mock",
    generateObject: ({ messages }) => {
      const text = messages.map((message) => message.content).join("\n");
      const ids = [...text.matchAll(CANDIDATE_LINE)].flatMap((match) =>
        match[1] === undefined ? [] : [match[1]],
      );
      const last = ids.at(-1);
      if (!last) {
        return Promise.resolve({
          object: {
            action: "wait",
            utterance: "",
            revealConstraintIds: [],
            evidenceEventIds: [],
            rationaleCode: "requirement_gap",
          },
          usage: { costUsd: 0 },
        });
      }
      return Promise.resolve({
        object: {
          action: "probe",
          utterance: "What breaks first when that part is under peak load?",
          revealConstraintIds: [],
          evidenceEventIds: [last],
          rationaleCode: "failure_mode",
        },
        usage: { costUsd: 0 },
      });
    },
  };
}
