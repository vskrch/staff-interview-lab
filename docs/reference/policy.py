"""Executable oracle for the turn gate, utterance checks, evidence checks and
score aggregation (docs/SPEC.md §6, §8). It defines behavior; it is not app
code. The TypeScript port must pass every vector in cases.json.

Run: python3 docs/reference/test_policy.py
"""
from __future__ import annotations

import json
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path

P = json.loads((Path(__file__).parents[2] / "content" / "policy.json").read_text())


def normalize(text: str) -> str:
    """NFKC, lowercase, every run of non-letter/non-digit characters -> one space.
    JS equivalent: s.normalize('NFKC').toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, ' ').trim()
    """
    text = unicodedata.normalize("NFKC", text).lower()
    return " ".join(re.sub(r"[\W_]+", " ", text).split())


def contains(haystack: str, phrase: str) -> bool:
    """Word-bounded match of normalized phrase inside normalized haystack."""
    needle = normalize(phrase)
    return bool(needle) and f" {needle} " in f" {normalize(haystack)} "


# --- Turn gate -------------------------------------------------------------

@dataclass(frozen=True)
class GateContext:
    paused: bool
    ended: bool
    remaining_s: float
    candidate_speaking: bool
    interviewer_speaking: bool
    decision_in_flight: bool
    explicit_request: bool          # candidate asked for a repeat/clarification/next step
    unanswered_candidate_turn: bool  # a finished candidate turn the interviewer has not answered
    s_since_interviewer_utterance: float
    s_since_candidate_activity: float  # speech or diagram change
    s_since_last_checkin: float


def gate(ctx: GateContext) -> str:
    """'turn' = ask the decision model; 'checkin' = one silence check-in allowed; 'hold'."""
    if (ctx.paused or ctx.ended or ctx.remaining_s <= 0 or ctx.candidate_speaking
            or ctx.interviewer_speaking or ctx.decision_in_flight):
        return "hold"
    if ctx.explicit_request:
        return "turn"
    if ctx.unanswered_candidate_turn:
        return "turn" if ctx.s_since_interviewer_utterance >= P["debounceS"] else "hold"
    quiet_s = min(ctx.s_since_candidate_activity, ctx.s_since_interviewer_utterance)
    if quiet_s >= P["silenceCheckinS"] and ctx.s_since_last_checkin >= P["checkinCooldownS"]:
        return "checkin"
    return "hold"


# --- Utterance checks (subset of decision validation, SPEC §6.4) ------------

def check_utterance(action: str, text: str, number_sources: list[str],
                    candidate_texts: list[str], leak_phrases: list[str]) -> list[str]:
    """Return sorted rejection reasons; [] means the utterance passes.
    number_sources: card constraint and probe texts the interviewer may draw numbers from.
    candidate_texts: everything the candidate has said so far (numbers and leak phrases
    the candidate introduced are allowed back)."""
    if action == "wait":
        return ["wait_with_text"] if text.strip() else []
    words = normalize(text).split()
    if not words:
        return ["empty_text"]
    reasons: set[str] = set()
    if text.count("?") > P["maxQuestionMarks"]:
        reasons.add("multiple_questions")
    if len(words) > P["maxWords"]:
        reasons.add("too_long")
    for phrase in leak_phrases:
        if contains(text, phrase) and not any(contains(t, phrase) for t in candidate_texts):
            reasons.add(f"leak:{normalize(phrase)}")
    if any(contains(text, p) for p in P["proposalPhrases"]):
        reasons.add("proposal")
    if any(contains(text, p) for p in P["praisePhrases"]):
        reasons.add("praise")
    allowed = set(re.findall(r"\d+", normalize(" ".join(number_sources + candidate_texts))))
    for number in re.findall(r"\d+", normalize(text)):
        if number not in allowed:
            reasons.add(f"ungrounded_number:{number}")
    return sorted(reasons)


# --- Evidence checks (SPEC §8.2) -------------------------------------------

@dataclass(frozen=True)
class Event:
    event_id: str
    sequence: int
    speaker: str  # 'candidate' | 'interviewer'
    text: str


def check_quote(event_id: str, quote: str, events: list[Event]) -> str:
    """'ok' or a rejection code. Literal check only: it does not prove the quote
    supports the evaluator's inference."""
    event = next((e for e in events if e.event_id == event_id), None)
    if event is None:
        return "unknown_event"
    if event.speaker != "candidate":
        return "not_candidate"
    if len(normalize(quote).split()) < P["minQuoteWords"]:
        return "too_short"
    if not contains(event.text, quote):
        return "not_found"
    if any(e.speaker == "interviewer" and e.sequence < event.sequence and contains(e.text, quote)
           for e in events):
        return "echo"
    return "ok"


# --- Score aggregation (SPEC §8.3) -----------------------------------------

def aggregate(scores: dict[str, int | None], weights: dict[str, int],
              min_coverage_pct: int) -> dict[str, float | None]:
    """Integer percent weights. Null = not observed and is excluded; 0 = demonstrated
    incorrect and counts. Overall is withheld below min coverage, never renormalized
    into a pass."""
    if set(scores) != set(weights):
        raise ValueError("scores and weights must cover the same dimensions")
    observed = {d: s for d, s in scores.items() if s is not None}
    coverage = sum(weights[d] for d in observed)
    if not observed or coverage < min_coverage_pct:
        return {"coverage_pct": coverage, "overall": None}
    return {"coverage_pct": coverage,
            "overall": sum(weights[d] * s for d, s in observed.items()) / coverage}
