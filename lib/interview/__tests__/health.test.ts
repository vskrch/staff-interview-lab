import {
  consecutiveInterviewerFailures,
  interviewerUnavailable,
} from "../health";

function failure(): { type: string; payload: unknown } {
  return {
    type: "provider_event",
    payload: { kind: "error", detail: { stage: "decision", message: "boom" } },
  };
}

function turn(): { type: string; payload: unknown } {
  return { type: "interviewer_turn", payload: {} };
}

describe("interviewer health", () => {
  it("counts consecutive decision failures", () => {
    expect(consecutiveInterviewerFailures([failure(), failure()])).toBe(2);
    expect(interviewerUnavailable([failure(), failure()])).toBe(false);
  });

  it("flags three failures in a row", () => {
    expect(interviewerUnavailable([failure(), failure(), failure()])).toBe(
      true,
    );
  });

  it("resets on a valid decision", () => {
    const events = [failure(), failure(), turn(), failure()];
    expect(consecutiveInterviewerFailures(events)).toBe(1);
    expect(interviewerUnavailable(events)).toBe(false);
  });

  it("ignores non-decision provider events and rejections", () => {
    expect(
      consecutiveInterviewerFailures([
        { type: "decision_rejected", payload: { reasons: ["praise"] } },
        {
          type: "provider_event",
          payload: { kind: "latency", detail: { stage: "decision" } },
        },
        {
          type: "provider_event",
          payload: { kind: "error", detail: { stage: "speech" } },
        },
      ]),
    ).toBe(0);
  });
});
