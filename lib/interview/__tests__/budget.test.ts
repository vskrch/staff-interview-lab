import { loadContent } from "../content";
import {
  PricingError,
  canStart,
  costOf,
  dayKey,
  evaluatorReserve,
  sessionCapReached,
  spendOnDay,
  stalePrices,
} from "../budget";
import type { SessionEvent } from "../types";

const content = loadContent();
const pricing = content.pricing;

describe("costOf", () => {
  it("prices input and output tokens per million", () => {
    expect(
      costOf(
        { inputTokens: 1_000_000, outputTokens: 1_000_000 },
        "gpt-6.1-terra",
        pricing,
      ),
    ).toBeCloseTo(6, 10);
  });

  it("bills cached input at the cached rate", () => {
    expect(
      costOf(
        {
          inputTokens: 1_000_000,
          cachedInputTokens: 1_000_000,
          outputTokens: 0,
        },
        "gpt-6.1-terra",
        pricing,
      ),
    ).toBeCloseTo(0.05, 10);
  });

  it("prices transcription per audio minute", () => {
    expect(
      costOf({ audioSeconds: 600 }, "gpt-live-transcribe", pricing),
    ).toBeCloseTo(0.17, 10);
  });

  it("prices TTS audio output", () => {
    expect(
      costOf({ outputTokens: 1_000_000 }, "gpt-4o-mini-tts", pricing),
    ).toBeCloseTo(12, 10);
  });

  it("returns 0 for no usage", () => {
    expect(costOf({}, "gpt-6.1-terra", pricing)).toBe(0);
  });

  it("throws on an unknown model", () => {
    expect(() => costOf({ inputTokens: 1 }, "nope", pricing)).toThrow(
      PricingError,
    );
  });

  it("throws when the model has no rate for the usage", () => {
    expect(() =>
      costOf({ inputTokens: 100 }, "gpt-live-transcribe", pricing),
    ).toThrow(PricingError);
  });

  it("cached tokens above input never over-credit", () => {
    const cost = costOf(
      { inputTokens: 10, cachedInputTokens: 999, outputTokens: 0 },
      "gpt-6.1-terra",
      pricing,
    );
    expect(cost).toBeGreaterThanOrEqual(0);
    expect(cost).toBeCloseTo((10 * 0.05) / 1_000_000, 12);
  });
});

describe("reserve and caps", () => {
  it("reads the evaluator reserve", () => {
    expect(evaluatorReserve(pricing)).toBe(pricing.evaluatorReserveUsd);
  });

  it("ends at budget minus reserve", () => {
    const reserve = evaluatorReserve(pricing);
    expect(sessionCapReached(3 - reserve - 0.01, 3, reserve)).toBe(false);
    expect(sessionCapReached(3 - reserve, 3, reserve)).toBe(true);
  });

  it("blocks new sessions when today's budget is spent", () => {
    expect(canStart({ dailySpendUsd: 10, dailyBudgetUsd: 10 }).allowed).toBe(
      false,
    );
    expect(
      canStart({
        dailySpendUsd: 9.5,
        dailyBudgetUsd: 10,
        sessionBudgetUsd: 3,
        reserveUsd: 0.25,
      }).reason,
    ).toBe("daily_budget");
  });

  it("allows a session that fits", () => {
    expect(
      canStart({
        dailySpendUsd: 0,
        dailyBudgetUsd: 10,
        sessionBudgetUsd: 3,
        reserveUsd: 0.25,
      }).allowed,
    ).toBe(true);
  });

  it("refuses a session budget at or below its reserve", () => {
    expect(
      canStart({
        dailySpendUsd: 0,
        dailyBudgetUsd: 10,
        sessionBudgetUsd: 0.25,
        reserveUsd: 0.25,
      }).reason,
    ).toBe("session_budget");
  });
});

describe("daily spend", () => {
  const mk = (
    id: string,
    serverTime: string,
    costUsd: number,
    sessionId = "s",
  ): SessionEvent => ({
    v: 1,
    eventId: id,
    sessionId,
    sequence: 1,
    serverTime,
    type: "interviewer_turn",
    payload: {
      decision: {
        action: "wait",
        utterance: "",
        revealConstraintIds: [],
        evidenceEventIds: [],
        rationaleCode: "requirement_gap",
      },
      basedOnVersion: 0,
      usage: { costUsd },
    },
  });

  it("sums only the chosen local day across sessions", () => {
    const a = mk(
      "11111111-1111-4111-8111-111111111111",
      "2026-12-12T10:00:00.000Z",
      1.5,
      "a",
    );
    const b = mk(
      "22222222-2222-4222-8222-222222222222",
      "2026-12-12T23:00:00.000Z",
      2,
      "b",
    );
    const c = mk(
      "33333333-3333-4333-8333-333333333333",
      "2026-12-11T10:00:00.000Z",
      9,
      "a",
    );
    const day = new Date(2026, 11, 12, 12, 0, 0);
    expect(spendOnDay([[a, c], [b]], day)).toBe(3.5);
  });

  it("counts provider_event usage and assessment usage", () => {
    const provider: SessionEvent = {
      ...mk(
        "44444444-4444-4444-8444-444444444444",
        "2026-12-12T10:00:00.000Z",
        0,
      ),
      type: "provider_event",
      payload: { kind: "usage", detail: {}, usage: { costUsd: 0.5 } },
    };
    const assessment: SessionEvent = {
      ...mk(
        "55555555-5555-4555-8555-555555555555",
        "2026-12-12T11:00:00.000Z",
        0,
      ),
      type: "assessment_created",
      payload: {
        assessment: {
          dimensions: [],
          contradictions: [],
          summary: "",
          coveragePct: 0,
          overall: null,
          droppedCount: 0,
          rubricVersion: "rubric.v1",
          calibrated: false,
          model: "m",
        },
        usage: { costUsd: 0.75 },
      },
    };
    expect(spendOnDay([[provider, assessment]], new Date(2026, 11, 12))).toBe(
      1.25,
    );
  });

  it("resets at local midnight", () => {
    const lateTime = new Date(2026, 11, 12, 23, 59).toISOString();
    const earlyTime = new Date(2026, 11, 13, 0, 1).toISOString();
    const late = mk("66666666-6666-4666-8666-666666666666", lateTime, 1);
    const early = mk("77777777-7777-4777-8777-777777777777", earlyTime, 2);
    expect(spendOnDay([[late]], new Date(2026, 11, 12, 23, 59))).toBe(1);
    expect(spendOnDay([[late, early]], new Date(2026, 11, 13, 0, 1))).toBe(2);
    expect(dayKey(new Date(2026, 11, 13))).toBe("2026-12-13");
  });
});

describe("stale prices", () => {
  it("warns after 90 days and not before", () => {
    const checked = Date.parse("2026-12-12T00:00:00Z");
    const fresh = new Date(checked + 90 * 86_400_000);
    const stale = new Date(checked + 91 * 86_400_000);
    expect(stalePrices(pricing, fresh)).toHaveLength(0);
    const warnings = stalePrices(pricing, stale);
    expect(warnings.map((w) => w.model)).toContain("gpt-6.1-terra");
    expect(warnings.every((w) => w.ageDays > 90)).toBe(true);
  });
});
