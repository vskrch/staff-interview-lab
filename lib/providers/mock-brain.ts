/** Scripted mock brain for PROVIDER_MODE=mock (never used in live mode). */
import type { TextModel } from "@/lib/interview/types";

const CANDIDATE_LINE =
  /\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\] candidate:/g;

/** Validator-clean probes, cycled by candidate turn so the mock cannot repeat. */
const MOCK_PROBES = [
  "What breaks first when that part is under peak load?",
  "What happens to a retry when the downstream is still slow?",
  "Where does the first duplicate come from?",
  "What do you do when the queue backs up for one tenant?",
];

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
      // Deterministic fault injection for the mock provider (PLAN T7b): a
      // latest candidate turn containing this marker makes the decision fail,
      // so the "interviewer unavailable" banner is testable without a live
      // outage. Never reachable in live mode.
      const candidateTexts = [
        ...text.matchAll(/\[[0-9a-f-]{36}\] candidate: (.*)/g),
      ];
      const lastCandidateText = candidateTexts.at(-1)?.[1] ?? "";
      if (/\[fail-brain\]/i.test(lastCandidateText)) {
        return Promise.reject(new Error("simulated provider outage"));
      }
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
      const contradiction = /guarantee|always/i.test(
        candidateTexts.at(-1)?.[1] ?? "",
      )
        ? [
            {
              op: "contradiction",
              text: "A guarantee was claimed while retries remain possible.",
              eventIds: [last],
            },
          ]
        : undefined;
      const probe = MOCK_PROBES[(ids.length - 1) % MOCK_PROBES.length];
      return Promise.resolve({
        object: {
          action: "probe",
          utterance: probe,
          revealConstraintIds: [],
          evidenceEventIds: [last],
          rationaleCode: "failure_mode",
          ...(contradiction ? { ledger: contradiction } : {}),
        },
        usage: { costUsd: 0 },
      });
    },
  };
}
