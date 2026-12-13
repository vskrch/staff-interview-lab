# Staff Interview Lab: design rationale

Why the [SPEC](SPEC.md) is shaped the way it is: the estimates behind its numbers, how it fails, which alternatives lost, and what to revisit as it grows. The rules themselves live in the SPEC. When a rule there seems wrong, read the matching rationale here before escalating.

## 1. Assumptions

| Assumption | If it breaks |
|---|---|
| One user on their own machine, with the server on loopback | Multi-user hosting ([TD-20](TECH_DEBT.md#register)) |
| Current desktop Chrome on stable broadband, with a headset or echo-cancelling mic | VAD false triggers, latency misses (H1) |
| English, sessions of 60 minutes or less, a few sessions a day | Budget defaults, ledger size |
| The user brings their own OpenAI key and pays per use | Budget caps exist to bound surprise bills |
| Model prices and latencies below are estimates until T12, the paid voice smoke after T13b, and H1 measure them | Revise SESSION_BUDGET_USD and the targets |

## 2. Flows

The component diagram is in SPEC §3. Here is one voice turn:

```
Candidate      Browser (Ears+VAD, Mouth)          Server (routes, ledger)            OpenAI
   │ speaks ───▶ VAD speechStarted ── stop Mouth if playing (interrupted)
   │ pauses ───▶ VAD speechStopped (after hangover)
   │             input_audio_buffer.commit ───────────────────────────────────────▶ transcription
   │             ◀──────────────────────────────── ...input_audio_transcription.completed
   │             POST /events candidate_turn ───▶ append, update in-memory state
   │             POST /turn ────────────────────▶ gate = turn → brain ────────────▶ text model
   │                                              ◀─────────────────────────────── decision
   │                                              validate → append interviewer_turn
   │             ◀───────────────────────────── interviewer_turn
   │             POST /speech {eventId} ────────▶ proxy TTS stream ───────────────▶ audio/speech
   │ hears ◀──── Mouth plays PCM chunks ◀──────── PCM chunks ◀──────────────────────
```

Session lifecycle: `active ⇄ paused (candidate | recovery) → ended (time | candidate | budget) → assessed`.

## 3. Estimates

### Load per 45-minute voice session

- **Turns:** about 80 candidate turns, each calling the brain once, with about 5% retried. About 50 interviewer turns are spoken, at around 20 words each.
- **Brain context** starts near 3k tokens (prompt plus card) and grows to about 10k: roughly 4,800 words of transcript (candidate about 140 wpm for about 27 minutes, interviewer about 1,000 words) plus about 0.5k of diagram. That averages about 6.5k input tokens per call, so **about 0.5M input tokens per session**, plus about 15k output tokens.
- **Input tokens grow quadratically with session length**, because every call resends the whole transcript. Prompt caching cancels most of that cost only when the context's prefix is stable. That is why SPEC §10 orders the context stable → append-only → volatile.
- **Traffic to the server:** the 1-second tick plus events comes to 1–3 requests per second. That is trivial, as long as `/turn` reads in-memory state instead of re-reading the file (SPEC §5).

### Cost per session

| Item | Volume (45-minute voice) | Unit price | Cost |
|---|---|---|---|
| Transcription (`gpt-live-transcribe`) | 27–45 audio minutes (speech only vs everything streamed) | $0.017/min ([checked 2026-12-12](https://developers.openai.com/api/docs/pricing)) | $0.46–0.77 |
| TTS (`gpt-4o-mini-tts`) | about 7 minutes of interviewer speech | about $0.015/min (2025 list price, not re-checked) | about $0.11 |
| Brain | about 0.5M input tokens (mostly cached prefix), 15k output | depends on `DECISION_MODEL` | assume $0.10–0.50 |
| Evaluator | 1–2 calls: about 20k input, up to 15k output including reasoning | depends on `EVALUATOR_MODEL` | assume $0.10–0.40 |
| **Total** | | | **about $0.80–1.80** |

A 60-minute voice session comes to about $1.10–2.40, and a text session to about $0.20–0.90. **Decision:** `SESSION_BUDGET_USD` defaults to 3. The old default of 2 could end a long voice session early. Transcription is the biggest single cost. If silence is billed, up to about 40% of it is waste ([TD-8](TECH_DEBT.md#register)).

### Latency budget per voice turn

These are estimates, measured later as `provider_event{latency}` (SPEC §9).

| Stage | p50 estimate | Lever |
|---|---|---|
| VAD hangover (felt by the candidate, excluded from the metric) | 0.6–0.8 s | Tune in `voice.json` |
| Commit → transcript completed | 0.3–0.6 s | `delay: "low"` |
| `/turn`: gate and context build | < 0.05 s | In-memory state |
| Brain: first token plus about 80 output tokens | 0.6–1.2 s | Fast model, cached prefix, enum-heavy schema |
| Validation | < 0.01 s | Deterministic |
| TTS first audio | 0.2–0.5 s | PCM streaming |
| **Total (metric)** | **1.2–2.4 s** | Target p50 ≤ 1.5 s, p95 ≤ 2.5 s |

Meeting the target depends on the brain staying near 0.7 s. If it can't, the next lever is the speculative brain call ([TD-12](TECH_DEBT.md#register)).

### Storage

About 1–2 MB per session ledger, over 90% of it diagram scenes (about 100 revisions at about 15 KB each). A thousand sessions take 1–2 GB, which is fine locally ([TD-15](TECH_DEBT.md#register)).

## 4. Failure modes

| Failure | Behavior | Rule |
|---|---|---|
| Brain errors or times out | Counts as a rejected attempt: one retry, then `wait`. After 3 consecutive failed turns, a banner says the interviewer is unavailable and the gate keeps retrying | SPEC §6.4 |
| Ears disconnect | 3 reconnects, then fall back to text | SPEC §9 |
| TTS fails | The utterance is already in the transcript. After 3 failures the mouth is disabled for the session | SPEC §9 |
| Evaluator fails | The debrief shows "Assessment pending" with a Retry button. The ledger is intact | SPEC §8.1 |
| Server crash or closed tab mid-session | Recovery pause, effective from the last contact, so dead time never counts | SPEC §5 |
| Crash during a write | The loader drops a truncated final line and logs it | SPEC §5 |
| Session open in two tabs | The second tab gets `session_open_elsewhere` | SPEC §5 |
| Budget reached | Session ends, and the evaluator runs from its reserve | SPEC §12 |
| Prompt injection in speech or a diagram label | Validators enforce the leak, praise, grounding and evidence rules whatever the model writes | SPEC §6.4, §11 |

## 5. Trade-offs

The decisions that are expensive to reverse each have a full ADR, with every option weighed:

- [ADR-0001](adr/0001-voice-pipeline.md): the voice pipeline. Transcription, text brain and TTS in one Next.js process, chosen over speech-to-speech models (including GPT-Live-1.1), relay mode, and LiveKit or Pipecat.
- [ADR-0002](adr/0002-session-ledger.md): a server-owned, append-only JSONL event log with a 1-second pull tick, chosen over client state, a mutable document, SQLite, and push.
- [ADR-0003](adr/0003-deterministic-policy.md): rule-based checks enforce the interview policy, with an LLM judge only offline in the benchmark.

The smaller decisions are cheap to reverse:

| Decision | Chosen | Rejected | Why | Revisit when |
|---|---|---|---|---|
| Whiteboard | Scene → graph text | Images to a vision model | Deterministic, cheap, and keeps uncertainty explicit | Candidates rely on layout or annotations the graph misses ([SPEC §16.5](SPEC.md#165-held-for-a-trigger)) |
| Turn detection | Client energy VAD + push-to-talk | Silero VAD now; server VAD, which the model doesn't support | No dependency, works today | H1 reports false triggers (Silero is pre-approved) |
| Scoring | One evaluator call after the session | Live scoring during the session | Independent of the interviewer, simpler | A mode needs coaching during the session. Guided hints are authored, so P1 doesn't ([SPEC §16.2](SPEC.md#162-guided-mode)) |
| Base | Fork loadout | Fresh scaffold | Next, Excalidraw and shadcn are already wired together | T1 fallback rule |

## 6. Revisit as it grows

Each growth item has a score and a trigger in [TECH_DEBT.md](TECH_DEBT.md): silence billing (TD-8), the speculative brain call (TD-12), diagram storage (TD-15), calibration (TD-18), SQLite (TD-19) and multi-user hosting (TD-20). A second provider is held for a trigger ([SPEC §16.5](SPEC.md#165-held-for-a-trigger)).
