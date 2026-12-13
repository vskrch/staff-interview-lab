/** @jest-environment node */
/**
 * Scripted-session cases (TESTING §4). Each JSON file runs against the real
 * API handlers with a fake clock; expectations assert the gate, the validator
 * reasons, the brain call count and the final ledger.
 */
import { countEvents, loadCases, runScriptedCase } from "./runner";
import type { ScriptedExpectation } from "./runner";

const UUID =
  /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi;

function normalise(text: string): string {
  return text.replaceAll(UUID, "[id]");
}

const cases = loadCases();

describe.each(cases.map((scripted) => [scripted.id, scripted] as const))(
  "scripted case %s",
  (_id, scripted) => {
    it("matches every expectation", async () => {
      const result = await runScriptedCase(scripted);

      result.results.forEach((actual, index) => {
        const merged: ScriptedExpectation = {};
        for (const expected of actual.expectations) {
          if (expected.gate !== undefined) merged.gate = expected.gate;
          if (expected.interviewer !== undefined) {
            merged.interviewer = expected.interviewer;
          }
          if (expected.rejected !== undefined)
            merged.rejected = expected.rejected;
          if (expected.stale !== undefined) merged.stale = expected.stale;
          if (expected.brainCalls !== undefined) {
            merged.brainCalls = expected.brainCalls;
          }
        }

        if (merged.gate !== undefined) {
          expect({ step: index, gate: actual.gate }).toEqual({
            step: index,
            gate: merged.gate,
          });
        }
        if (merged.interviewer !== undefined) {
          expect({
            step: index,
            interviewer: actual.interviewerTurn !== null,
          }).toEqual({ step: index, interviewer: merged.interviewer });
        }
        if (merged.stale !== undefined) {
          expect({ step: index, stale: actual.stale }).toEqual({
            step: index,
            stale: merged.stale,
          });
        }
        if (merged.rejected !== undefined) {
          const reasons = actual.newEvents
            .filter((event) => event.type === "decision_rejected")
            .flatMap((event) => event.payload.reasons)
            .sort();
          expect({ step: index, reasons }).toEqual({
            step: index,
            reasons: [...merged.rejected].sort(),
          });
        }
        if (merged.brainCalls !== undefined) {
          expect({ step: index, calls: actual.brainCalls }).toEqual({
            step: index,
            calls: merged.brainCalls,
          });
        }
      });

      expect(result.results.length).toBeGreaterThan(0);

      const end = scripted.end;
      if (end?.counts) {
        for (const [type, count] of Object.entries(end.counts)) {
          expect({
            type,
            count: countEvents(
              result.events,
              type as (typeof result.events)[number]["type"],
            ),
          }).toEqual({ type, count });
        }
      }
      if (end?.ended) {
        const ended = result.events.filter((event) => event.type === "ended");
        expect(ended).toHaveLength(1);
        expect(ended[0]?.payload.reason).toBe(end.ended);
      }
      if (end?.state) {
        expect(result.state).toMatchObject(end.state);
      }
      if (end?.hintLevels) {
        expect(
          result.hints.map((event) =>
            event.type === "hint_given" ? event.payload.level : -1,
          ),
        ).toEqual(end.hintLevels);
      }

      expect(
        result.context === null
          ? "no brain call"
          : result.context.map((message) => ({
              role: message.role,
              content: normalise(message.content),
            })),
      ).toMatchSnapshot();
    });
  },
);
