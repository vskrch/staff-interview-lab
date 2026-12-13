/**
 * Deterministic turn policy: gate, utterance checks, quote checks and score
 * aggregation (SPEC §6, §8). Faithful port of the oracle docs/reference/policy.py;
 * every vector in docs/reference/cases.json must pass. Pure functions: no React,
 * Next or Node imports.
 */
import type { Policy } from "./content";
import type { Action, GateContext, GateDecision } from "./types";

/** NFKC, lowercase, every run of non-letter/non-digit characters -> one space. */
export function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Word-bounded match of the normalized phrase inside the normalized haystack. */
export function contains(haystack: string, phrase: string): boolean {
  const needle = normalize(phrase);
  return needle !== "" && ` ${normalize(haystack)} `.includes(` ${needle} `);
}

// --- Turn gate -------------------------------------------------------------

/** 'turn' = ask the decision model; 'checkin' = one silence check-in allowed; 'hold'. */
export function gate(ctx: GateContext, policy: Policy): GateDecision {
  if (
    ctx.paused ||
    ctx.ended ||
    ctx.remainingS <= 0 ||
    ctx.candidateSpeaking ||
    ctx.interviewerSpeaking ||
    ctx.decisionInFlight
  ) {
    return "hold";
  }
  if (ctx.explicitRequest) return "turn";
  if (ctx.unansweredCandidateTurn) {
    return ctx.sSinceInterviewerUtterance >= policy.debounceS ? "turn" : "hold";
  }
  const quietS = Math.min(
    ctx.sSinceCandidateActivity,
    ctx.sSinceInterviewerUtterance,
  );
  if (
    quietS >= policy.silenceCheckinS &&
    ctx.sSinceLastCheckin >= policy.checkinCooldownS
  ) {
    return "checkin";
  }
  return "hold";
}

// --- Utterance checks (subset of decision validation, SPEC §6.4) ------------

export interface UtteranceInput {
  action: Action;
  text: string;
  /** Card constraint and probe texts the interviewer may draw numbers from. */
  numberSources: string[];
  /** Everything the candidate has said so far. */
  candidateTexts: string[];
  leakPhrases: string[];
}

/** Sorted rejection reasons; [] means the utterance passes. */
export function checkUtterance(
  input: UtteranceInput,
  policy: Policy,
): string[] {
  const { action, text, numberSources, candidateTexts, leakPhrases } = input;
  if (action === "wait") {
    return text.trim() ? ["wait_with_text"] : [];
  }
  const normalized = normalize(text);
  if (!normalized) return ["empty_text"];

  const reasons = new Set<string>();
  if (text.split("?").length - 1 > policy.maxQuestionMarks) {
    reasons.add("multiple_questions");
  }
  if (normalized.split(" ").length > policy.maxWords) {
    reasons.add("too_long");
  }
  for (const phrase of leakPhrases) {
    if (
      contains(text, phrase) &&
      !candidateTexts.some((said) => contains(said, phrase))
    ) {
      reasons.add(`leak:${normalize(phrase)}`);
    }
  }
  if (policy.proposalPhrases.some((phrase) => contains(text, phrase))) {
    reasons.add("proposal");
  }
  if (policy.praisePhrases.some((phrase) => contains(text, phrase))) {
    reasons.add("praise");
  }

  const allowed = new Set(
    numbersIn(normalize([...numberSources, ...candidateTexts].join(" "))),
  );
  for (const number of numbersIn(normalize(text))) {
    if (!allowed.has(number)) reasons.add(`ungrounded_number:${number}`);
  }
  return [...reasons].sort();
}

function numbersIn(text: string): string[] {
  return text.match(/\p{Nd}+/gu) ?? [];
}

// --- Evidence checks (SPEC §8.2) -------------------------------------------

export interface QuoteEvent {
  eventId: string;
  sequence: number;
  speaker: "candidate" | "interviewer";
  text: string;
}

export type QuoteVerdict =
  "ok" | "unknown_event" | "not_candidate" | "too_short" | "not_found" | "echo";

/**
 * 'ok' or a rejection code. Literal check only: it does not prove the quote
 * supports the evaluator's inference.
 */
export function checkQuote(
  input: { eventId: string; quote: string; events: QuoteEvent[] },
  policy: Policy,
): QuoteVerdict {
  const { eventId, quote, events } = input;
  const event = events.find((candidate) => candidate.eventId === eventId);
  if (!event) return "unknown_event";
  if (event.speaker !== "candidate") return "not_candidate";

  const normalizedQuote = normalize(quote);
  const quoteWords = normalizedQuote ? normalizedQuote.split(" ") : [];
  if (quoteWords.length < policy.minQuoteWords) return "too_short";

  if (!contains(event.text, quote)) return "not_found";
  const echoes = events.some(
    (other) =>
      other.speaker === "interviewer" &&
      other.sequence < event.sequence &&
      contains(other.text, quote),
  );
  if (echoes) return "echo";
  return "ok";
}

// --- Score aggregation (SPEC §8.3) -----------------------------------------

export interface AggregateResult {
  coveragePct: number;
  overall: number | null;
}

/**
 * Integer percent weights. Null = not observed and is excluded; 0 = demonstrated
 * incorrect and counts. Overall is withheld below min coverage, never renormalized
 * into a pass.
 */
export function aggregate(
  scores: Record<string, number | null>,
  weights: Record<string, number>,
  minCoveragePct: number,
): AggregateResult {
  const scoreDims = Object.keys(scores);
  const weightDims = Object.keys(weights);
  if (
    scoreDims.length !== weightDims.length ||
    scoreDims.some((dim) => !Object.prototype.hasOwnProperty.call(weights, dim))
  ) {
    throw new Error("scores and weights must cover the same dimensions");
  }
  for (const dim of scoreDims) {
    const score = scores[dim];
    if (score !== null && !Number.isFinite(score)) {
      throw new Error(`score for ${dim} must be a finite number or null`);
    }
  }

  const weightOf = (dim: string): number => {
    const weight = weights[dim];
    if (weight === undefined) throw new Error(`No weight for dimension ${dim}`);
    return weight;
  };
  const observed = scoreDims.filter((dim) => scores[dim] !== null);
  const coveragePct = observed.reduce((sum, dim) => sum + weightOf(dim), 0);
  if (observed.length === 0 || coveragePct < minCoveragePct) {
    return { coveragePct, overall: null };
  }
  const weighted = observed.reduce(
    (sum, dim) => sum + weightOf(dim) * (scores[dim] as number),
    0,
  );
  return { coveragePct, overall: weighted / coveragePct };
}
