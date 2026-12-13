/**
 * Runs every vector in docs/reference/cases.json against the TypeScript port,
 * exactly as docs/reference/test_policy.py does against the oracle. The test reads
 * content/policy.json and cases.json from disk so the oracle stays the source.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  aggregate,
  checkQuote,
  checkUtterance,
  contains,
  gate,
  normalize,
  type QuoteEvent,
  type QuoteVerdict,
} from "../policy";
import type { Policy } from "../content";
import type { Action, GateContext, GateDecision } from "../types";

const repoRoot = path.resolve(__dirname, "../../..");
const policy = JSON.parse(
  readFileSync(path.join(repoRoot, "content", "policy.json"), "utf8"),
) as Policy;

interface GateCase {
  name: string;
  ctx: Record<string, boolean | number>;
  expect: GateDecision;
}

interface UtteranceCase {
  name: string;
  action: Action;
  text: string;
  number_sources: string[];
  candidate: string[];
  expect: string[];
}

interface QuoteCase {
  event_id: string;
  quote: string;
  expect: QuoteVerdict;
}

interface AggregateCase {
  name: string;
  scores: Record<string, number | null>;
  expect: { coverage_pct: number; overall: number | null };
}

interface CasesFile {
  gate: { base: Record<string, boolean | number>; cases: GateCase[] };
  utterance: { leak_phrases: string[]; cases: UtteranceCase[] };
  quote: {
    events: {
      event_id: string;
      sequence: number;
      speaker: QuoteEvent["speaker"];
      text: string;
    }[];
    cases: QuoteCase[];
  };
  aggregate: {
    weights: Record<string, number>;
    min_coverage_pct: number;
    cases: AggregateCase[];
  };
}

const cases = JSON.parse(
  readFileSync(path.join(repoRoot, "docs", "reference", "cases.json"), "utf8"),
) as CasesFile;

const GATE_KEYS: Record<string, keyof GateContext> = {
  paused: "paused",
  ended: "ended",
  remaining_s: "remainingS",
  candidate_speaking: "candidateSpeaking",
  interviewer_speaking: "interviewerSpeaking",
  decision_in_flight: "decisionInFlight",
  explicit_request: "explicitRequest",
  unanswered_candidate_turn: "unansweredCandidateTurn",
  s_since_interviewer_utterance: "sSinceInterviewerUtterance",
  s_since_candidate_activity: "sSinceCandidateActivity",
  s_since_last_checkin: "sSinceLastCheckin",
};

function toGateContext(raw: Record<string, boolean | number>): GateContext {
  const ctx: Record<string, boolean | number> = {};
  for (const [key, value] of Object.entries(raw)) {
    const field = GATE_KEYS[key];
    if (!field) throw new Error(`unknown gate field in cases.json: ${key}`);
    ctx[field] = value;
  }
  return ctx as unknown as GateContext;
}

const quoteEvents: QuoteEvent[] = cases.quote.events.map((event) => ({
  eventId: event.event_id,
  sequence: event.sequence,
  speaker: event.speaker,
  text: event.text,
}));

describe("normalize / contains", () => {
  test("NFKC, lowercase and non-letter runs collapse to one space", () => {
    expect(normalize("  Exponential   Backoff! ")).toBe("exponential backoff");
    expect(normalize("ﬁle_drop—now")).toBe("file drop now");
  });

  test("contains is word-bounded and ignores an empty phrase", () => {
    expect(
      contains("retry with exponential backoff", "exponential backoff"),
    ).toBe(true);
    expect(contains("bounded retries", "bound")).toBe(false);
    expect(contains("anything at all", "   ")).toBe(false);
  });
});

describe("gate vectors", () => {
  test.each(cases.gate.cases)("$name", (vector) => {
    const ctx = toGateContext({ ...cases.gate.base, ...vector.ctx });
    expect(gate(ctx, policy)).toBe(vector.expect);
  });
});

describe("utterance vectors", () => {
  test.each(cases.utterance.cases)("$name", (vector) => {
    const reasons = checkUtterance(
      {
        action: vector.action,
        text: vector.text,
        numberSources: vector.number_sources,
        candidateTexts: vector.candidate,
        leakPhrases: cases.utterance.leak_phrases,
      },
      policy,
    );
    expect(reasons).toEqual([...vector.expect].sort());
  });
});

describe("quote vectors", () => {
  test.each(cases.quote.cases)("$event_id: $quote", (vector) => {
    expect(
      checkQuote(
        { eventId: vector.event_id, quote: vector.quote, events: quoteEvents },
        policy,
      ),
    ).toBe(vector.expect);
  });
});

describe("aggregate vectors", () => {
  const { weights, min_coverage_pct: minCoveragePct } = cases.aggregate;

  test.each(cases.aggregate.cases)("$name", (vector) => {
    const result = aggregate(vector.scores, weights, minCoveragePct);
    expect(result.coveragePct).toBe(vector.expect.coverage_pct);
    expect(result.overall).toBe(vector.expect.overall);
  });

  test("mismatched dimensions throw", () => {
    expect(() =>
      aggregate({ requirements: 3 }, { requirements: 50, sizing: 50 }, 60),
    ).toThrow("scores and weights must cover the same dimensions");
  });

  test("NaN in scores throws instead of counting as observed", () => {
    expect(() =>
      aggregate(
        { requirements: Number.NaN, sizing: 2 },
        { requirements: 50, sizing: 50 },
        60,
      ),
    ).toThrow("score for requirements must be a finite number or null");
  });

  test("infinite scores throw", () => {
    expect(() =>
      aggregate(
        { requirements: Number.POSITIVE_INFINITY },
        { requirements: 100 },
        60,
      ),
    ).toThrow("score for requirements must be a finite number or null");
  });
});
