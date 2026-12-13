# ADR-0001: Voice pipeline of transcription, text brain and TTS

**Status:** Accepted
**Date:** 2026-12-12
**Deciders:** Project owner (delegated to the principal-engineer kit review)

## Context

These requirements force the choice:

- **Only validated text may be spoken.** The mock interviewer must never leak a solution, praise, or invent scenario facts, and that is enforced by checks before speech ([ADR-0003](0003-deterministic-policy.md), [SPEC §6.4](../SPEC.md#64-validation)).
- **The evaluator needs exact candidate transcripts with stable event IDs** to verify quoted evidence ([SPEC §8.2](../SPEC.md#82-evidence-validation)).
- Sessions run 30–60 minutes and must survive pauses, reconnects and provider loss.
- The app is local and single-user: one runtime, the user's own key, a $3 session cap.
- Latency target: p95 ≤ 2.5 s from end of speech to first audio.

The base (loadout) makes a speech-to-speech realtime model the interviewer. It is capped at 30 minutes and drops context every 8 minutes.

**Facts checked 2026-12-12:**
- `gpt-live-transcribe`: $0.017/min, transcription-type client secrets over WebRTC, no server VAD.
- `/v1/audio/speech` streams PCM.
- GPT-Live-1.1:
  - full-duplex speech-to-speech, $0.05/min active and $0.02/min standby;
  - can delegate reasoning to a backend text model;
  - no structured outputs;
  - about 0.8 s turn-taking according to a community post, not an official figure.
  - User-side transcription is not confirmed, and verbatim speech of supplied text is not documented.
  - Its predecessor GPT-Live-1 shuts down on 2027-06-01.

## Decision

Split voice into three roles:
- **Ears:** realtime transcription with client VAD.
- **Brain:** a text model with structured output, validated by the server.
- **Mouth:** streaming TTS of the validated utterance.

All three run in the existing Next.js process. Details are in [SPEC §3](../SPEC.md#3-architecture) and [§9](../SPEC.md#9-voice).

## Options considered

### Option A: speech-to-speech model as the interviewer (the base; or GPT-Live-1.1, or the current realtime model with tools)

| Dimension | Assessment |
|---|---|
| Complexity | Low: the base already does it |
| Cost (live part, 45 minutes) | GPT-Live-1.1 up to about $2.25 at the active rate, plus about $0.77 more if a separate transcription stream is needed for evidence |
| Control | None: the model speaks before any check can run |
| Latency | Best: about 0.8 s reported |
| Fit | High with the base |

**Pros:** most natural full-duplex conversation, lowest latency, least code.
**Cons:** breaks the core requirement (unvalidated speech); candidate transcripts unconfirmed; no structured outputs; provider session limits and model churn.

### Option B: speech-to-speech model as a relay

The brain decides, and a realtime model with auto-response off is told to speak the validated text verbatim.

| Dimension | Assessment |
|---|---|
| Complexity | Medium: reuses the base's realtime glue, adds deviation detection |
| Cost | Realtime audio output plus transcription; higher than C |
| Control | Partial: the text is validated, but the model may paraphrase it |
| Latency | Brain hop plus realtime first audio, about the same as C |
| Fit | Medium |

**Pros:** one connection for audio in and out, built-in interruption handling.
**Cons:** paraphrase risk means a deviation check is needed after speaking; the session is stateful; costs more than C.

### Option C: transcription + text brain + TTS (chosen)

| Dimension | Assessment |
|---|---|
| Complexity | Medium: client VAD, PCM playback, two provider APIs |
| Cost | About $0.67–1.38 live ([DESIGN §3](../DESIGN.md#3-estimates)) |
| Control | Full: TTS reads exactly the validated text |
| Latency | 1.2–2.4 s estimated, the slowest option |
| Fit | High: one process, and the voice link holds no state |

**Pros:** exact validated speech; reconnects and pauses are trivial; cheapest; each role can switch provider separately (Gemini is held for a trigger, [SPEC §16.5](../SPEC.md#165-held-for-a-trigger)); exact candidate transcripts.
**Cons:** highest latency; VAD and echo handling are ours to build; half-duplex feel, so the candidate can't overlap naturally.

### Option D: media-framework agent (LiveKit Agents or Pipecat) running STT → brain → TTS

| Dimension | Assessment |
|---|---|
| Complexity | High: SFU server, agent worker, usually a second runtime |
| Cost | Provider costs as in C, plus LiveKit Cloud or self-hosting |
| Control | Full, through a custom LLM node |
| Latency | About the same as C, with mature turn detection |
| Fit | Low for a local single-user app |

**Pros:** proven VAD, turn detection and interruptions; provider plugins; scales to multi-party and telephony.
**Cons:** infrastructure and a second runtime for a single user; departs from the base.

## Trade-off analysis

Control is the product's promise, so it isn't traded. That rules out A, whatever its latency edge.

B, C and D can all speak validated text. C gets there with the least machinery and the lowest cost, and it is the only one that guarantees verbatim speech without a check after the fact. D's strengths (turn detection, multi-party, telephony) matter at a scale P0 doesn't have, and D is still available as an escape hatch.

C's price is about 0.5–1 s of extra latency compared with speech-to-speech. The latency budget in DESIGN §3 shows the target holds only if the brain stays near 0.7 s.

## Consequences

- **Easier:** reconnects, pauses and provider loss need no context replay; mock-driven tests cover the whole loop; transcripts are exact evidence; providers can be swapped per role.
- **Harder:**
  - client VAD and echo handling, mitigated by push-to-talk and pre-approved Silero;
  - streaming PCM playback;
  - keeping p95 at 2.5 s;
  - the conversation feels more turn-based than with full-duplex models.
- **Revisit when:**
  - H1 shows p95 above 2.5 s even with the speculative brain call ([TD-12](../TECH_DEBT.md#register)), or
  - a speech-to-speech model documents verbatim speech of supplied text **and** returns user transcripts. GPT-Live-1.1 is the closest candidate; re-check it. Then re-weigh A or B.
  - Multi-party or telephony is needed. Then D.

## Action items

1. [ ] Build Ears, client VAD and push-to-talk ([PLAN T13a](../PLAN.md#t13a-ears-review)), then Mouth ([T13b](../PLAN.md#t13b-mouth-review)).
2. [ ] Measure per-stage latency and silence billing in the paid smoke after T13b (gate H2) and in real-mic use (gate H1).
3. [ ] If H1 reports VAD false triggers, switch to `@ricky0123/vad-web` (pre-approved).
4. [ ] When H1 is done, re-check GPT-Live-1.1 against the revisit triggers above and record the result here.
