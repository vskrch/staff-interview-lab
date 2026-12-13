# ADR-0003: Deterministic enforcement of interview policy

**Status:** Accepted
**Date:** 2026-12-12
**Deciders:** Project owner (delegated to the principal-engineer kit review)

## Context

The product's promise rests on two guarantees:
- During a mock, the interviewer never teaches, leaks a solution, praises, or invents scenario facts.
- The debrief never credits evidence the candidate didn't produce.

Language models follow instructions probabilistically. Candidate input (speech and diagram labels) is untrusted and can carry prompt injection. CI has to verify the guarantees without paid calls. Per [DESIGN §3](../DESIGN.md#3-estimates), the latency budget has no room for another model call per turn: the brain alone takes 0.6–1.2 s of a 2.5 s p95 target.

## Decision

**Deterministic validators enforce the policy at runtime.** Every decision is checked for:
- schema and action fields;
- the word and question limits;
- leak phrases the candidate hasn't said;
- proposal and praise phrases;
- numbers grounded in the card or the candidate's words;
- referenced IDs that exist.

A failure gets one retry, then a silent `wait`. The evaluator's evidence is checked by quote substring, echo detection and diagram lookup.

The prompts still state the rules (defense in depth), but the guarantee comes from the validators. An LLM judge runs **only offline in the paid benchmark,** to measure the semantic leaks the validators miss. Rules: [SPEC §6.4](../SPEC.md#64-validation), [§8.2](../SPEC.md#82-evidence-validation). Behavior: [reference/policy.py](../reference/policy.py) and its 47 vectors.

## Options considered

### Option A: prompt only (trust the model's output)

| Dimension | Assessment |
|---|---|
| Guarantee | Weak: violated whenever the model slips or is injected |
| Latency and cost | None added |
| Testability | Only statistical, and needs paid runs |
| Semantic coverage | As good as the model's obedience |

**Pros:** no code. **Cons:** no guarantee at all, and untestable in CI.

### Option B: deterministic validators, retry, then a safe default (chosen)

| Dimension | Assessment |
|---|---|
| Guarantee | Strong for everything it checks, and immune to injection |
| Latency and cost | Under 10 ms, nothing paid |
| Testability | Full: shared vectors, plus mock-driven scripted cases |
| Semantic coverage | Misses paraphrased leaks ("park failed events somewhere for later" for a dead letter queue) and subtle leading questions |

**Pros:** explainable reason codes; cheap; testable.
**Cons:** phrase lists need curation per card; false positives cost a retry or a silent turn.

### Option C: an LLM judge on every decision

| Dimension | Assessment |
|---|---|
| Guarantee | Medium: better semantic coverage, but the judge can be injected too |
| Latency and cost | +0.3–1 s and one more model call per turn (about 80 per session) |
| Testability | Statistical only |
| Semantic coverage | Good |

**Pros:** catches paraphrased leaks. **Cons:** blows the latency budget and adds cost on every turn, without a hard guarantee.

### Option D: a fine-tuned or constrained-decoding interviewer model

| Dimension | Assessment |
|---|---|
| Guarantee | Medium, and not provable |
| Latency and cost | Training effort, and ties the app to one provider |
| Testability | Statistical |
| Semantic coverage | Unknown without data |

**Pros:** might reduce violations at the source. **Cons:** high effort with no data yet, and still needs B as the backstop.

## Trade-off analysis

Only B gives guarantees CI can prove, and B is the only option that fits the latency budget.

Its blind spot is semantic leaks that avoid the listed phrases. That is a *measurement* problem before it is an enforcement problem: we don't yet know how often it happens. So B runs in the hot path, and C runs offline over benchmark transcripts to measure the rate. Only a measured rate above target justifies putting a judge, or a narrower one, back in the hot path.

## Consequences

- **Easier:** guarantees proven in CI; every rejection explained by a reason code; no added cost or latency; injection can't switch the rules off.
- **Harder:**
  - cards need good `leakPhrases` (card lint enforces at least 8);
  - false positives make the interviewer go silent, so the rejection rate is tracked;
  - paraphrased leaks get through, and are caught only by the benchmark judge and human review.
- **Revisit when** benchmark targets miss ([SPEC §15](../SPEC.md#15-quality-targets)):
  - The decision rejection rate is above 10%: tune the prompt and phrase lists first.
  - Human-confirmed semantic leaks exceed 1 per 10 sessions: add a judge limited to the rationale codes where leaks occur, or extend the phrase lists from the judge's findings.

## Action items

1. [ ] Port the validators and pass all vectors ([PLAN T4](../PLAN.md#t4-policy-port)). Wire validation and retry into `/turn` ([PLAN T7b](../PLAN.md#t7b-turn-loop-and-scripted-sessions-review)).
2. [ ] Add the offline leak judge to the benchmark runner and report rejection and leak rates ([PLAN T14](../PLAN.md#t14-benchmark-runner)).
3. [ ] Feed confirmed leak phrasings back into card `leakPhrases` (H3 and later card revisions).
