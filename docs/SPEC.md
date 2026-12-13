# Staff Interview Lab: specification

What to build and the rules it obeys. Tickets live in [PLAN.md](PLAN.md). Prompts, rubric, cards and policy knobs live in [`content/`](../content/), which the app loads at runtime. Estimates, failure modes and trade-offs are in [DESIGN.md](DESIGN.md).

## 1. Product

A local, single-user practice app for system design interviews. The candidate picks an original problem card, a target level (senior or staff) and a duration, then runs a timed mock interview by voice or text while drawing on a whiteboard. An AI interviewer asks one validated question at a time. When the session ends, an independent evaluator writes a debrief in which every score cites verified evidence.

**P0 (the core):** mock mode; text and OpenAI voice; whiteboard observation; validated interviewer decisions; validated evidence in the debrief; local history with export and delete; cost caps; 3 original cards.

**P1 (completes the product, §16):** session replay, guided mode with hints, drill mode, and 12 cards.

**Not planned:** hosted or multi-user deployment, accounts, payments, avatars, vector databases, microservices, and analytics or telemetry of any kind (§11). The options in §16.5 wait for their triggers.

**Positioning:** practice feedback from an uncalibrated rubric until human gate H4 ([PLAN.md](PLAN.md#human-gates)). No hiring predictions.

## 2. Sources

Checked 2026-12-12 against the GitHub API and the code at the pinned commits.

| Source | License | Role |
|---|---|---|
| [VC444/loadout](https://github.com/VC444/loadout) @ `01500804e586c80ec604d3456a73ddc27d0504b0` | MIT | **Base.** Next.js 15.4.10, React 19.1.2, Excalidraw 0.18.0, `@openai/agents` 0.1.x, shadcn/ui, Jest 30 |
| [ccd97/SystemDesign.ai](https://github.com/ccd97/SystemDesign.ai) @ `b10b36a9b36b1d9be948b9398c16cc7e3db752d0` | MIT | Reference (React 18 + Vite + Electron). Port a module only if it runs in the browser, works with React 19 and is smaller than writing it |
| [Raj-Avvaru-25/mock-system-design-interviewer](https://github.com/Raj-Avvaru-25/mock-system-design-interviewer) | none | Read-only design reference. Copy nothing |
| [ngoanpv/DeepInterview](https://github.com/ngoanpv/DeepInterview) | Apache-2.0 | Optional reference |
| [subhm2004/PrepTalk](https://github.com/subhm2004/PrepTalk) | MIT | Optional reference |
| [system-design-primer](https://github.com/donnemartin/system-design-primer), [Google SRE books](https://sre.google/books/), [AWS REL05](https://docs.aws.amazon.com/wellarchitected/latest/framework/rel05.html) | content | Background for authoring cards. Link to them; write original text |
| OpenAI Realtime, Audio and Responses docs; Gemini Live docs | n/a | Confirm endpoints, model IDs, limits and prices when implementing |

**Base defects to fix** (each one has a ticket):

- `NEXT_PUBLIC_OPENAI_API_KEY` puts the key in the client bundle, and `/api/realtime` accepts a key sent by the browser.
- `zustand` (4.5.7) and `@openai/agents-realtime` (0.1.11) are imported but only installed transitively.
- Sessions are hard-capped at 30 minutes, and the 8-minute rotation drops conversation context.
- The realtime model *is* the interviewer: it speaks unvalidated text and has no controller.
- `/summary` shows hard-coded scores.
- `@vercel/analytics` and `@vercel/speed-insights` send telemetry.
- `.github/copilot-instructions.md` gives agents competing instructions.
- Lint runs the deprecated `next lint`, and there is no formatter.

## 3. Architecture

Ears, brain, mouth. The server owns all state and judgment. The browser captures input and renders.

```
Browser                                       Next.js server (127.0.0.1 only)
  Excalidraw ── graph diff ─────────────────▶  ledger: append-only JSONL per session
  Ears: realtime transcription (WebRTC) ────▶    │
  Text input ───────── candidate_turn ──────▶    ├─ gate → brain (text model, structured output)
  Mouth: plays TTS audio ◀── validated text ─    │        → validator → interviewer_turn
  Zustand: read-only projection of ledger        ├─ evaluator (after end) → assessment
                                                 └─ budget, credentials, hidden card fields
```

- **The ledger is the single source of truth.** Client state is a projection rebuilt from `GET /api/sessions/:id`. The client changes state only by appending events.
- **Provider connections are disposable.** The brain gets full context from the ledger on every call, and ears and mouth hold no conversation state. Reconnects, pauses and provider loss need no context replay. This replaces the base's rotation.
- **Only validated text reaches the candidate.** Ears never trigger a model response. The mouth speaks the exact validated utterance through TTS.
- **Text is always available**, and it is the automatic fallback when voice fails.

**Why ears and mouth instead of a realtime conversation model:** TTS speaks exactly the validated text, where a realtime model may paraphrase it. The voice link becomes stateless. Transcription plus TTS also costs far less than realtime audio output. **Fallback,** if transcription-only sessions are unavailable or measured too slow: a realtime conversation session with auto-response off, told to speak each validated utterance verbatim. Append `provider_event{speech_deviation}` whenever its output transcript differs.

**Interfaces** (TypeScript):

- `TextModel.generateObject(schema, messages, opts) → {object, usage}` (server): implementations `openai` and `mock` (scripted). Used by the brain and the evaluator.
- `Ears` (client): `connect(token)`, `close()`; events `speechStarted`, `speechStopped`, `transcriptFinal(text)`, `error`, `closed`. Implementations `openai-transcription` and `mock`.
- `Mouth` (client): `speak(eventId)`, `stop()`; events `audioStarted`, `audioEnded`. Implementations `openai-tts` (through the server route) and `mock`.
- Every implementation declares capabilities `{audioIn, audioOut, exactSpeech, imageIn}`, which feed the capability matrix in the release report.
- `Clock.now()` is injected wherever time matters. Tests use a fake clock.
- `PROVIDER_MODE=mock` swaps in every mock. While it is on, the UI shows a persistent "Mock providers" badge.

## 4. Stack and layout

- Keep the base: Next.js 15.4.x App Router, React 19, TypeScript strict, Tailwind 4, shadcn/ui, Zustand, Excalidraw 0.18.x (latest patch), Jest 30. Node 26 (active LTS), pinned in `.nvmrc` and `engines`.
- Add only Playwright (e2e), `@axe-core/playwright` (dev only, MPL-2.0), Prettier, typescript-eslint and the official `openai` SDK (server only). `@ricky0123/vad-web` is pre-approved, but only once the §9 upgrade trigger fires. Any other dependency needs a Decisions line in PROGRESS.md saying what it replaces and why it beats about 100 lines of our own code.
- Storage: `data/sessions/<sessionId>.jsonl` (gitignored), one event per line. No database.
- Lint: `eslint .` with typescript-eslint `strictTypeChecked` plus the Next rules, and zero warnings. tsconfig adds `noUncheckedIndexedAccess`, `noImplicitOverride` and `noFallthroughCasesInSwitch`. Every suppression carries a one-line reason.
- **`npm run verify` is the single gate:** typecheck, lint, format check, Jest with coverage thresholds, `python3 docs/reference/test_policy.py`, `next build`, the client-bundle secret scan, the annotation check (every lint suppression has a reason, every `TODO`/`FIXME` cites a TD ID), and Playwright e2e with axe checks on mocks. It makes no paid calls and finishes in under 10 minutes. Layers, thresholds and conventions are in [TESTING.md](TESTING.md).
- Domain logic lives in `lib/interview/` as pure functions (fold, gate, validators, graph extraction, aggregation) with no React or Next imports. Providers live in `lib/providers/` and routes in `app/api/`.
- `content/` is loaded and zod-validated at server start. An invalid file fails startup with the file and field named.

## 5. Session ledger

**Session config** (payload of `session_started`): `sessionId` (UUID), `cardId` and card version, `level` (`senior|staff`), `mode` (`interview`; P1 adds `guided` and `drill`, §16), `input` (`text|voice`), `durationMin` (30, 45 or 60; default 45), and the version and content hash of each prompt, rubric and policy file used.

**Event envelope:** `{v, eventId, sessionId, sequence, serverTime, type, payload}`. The client generates `eventId` (UUID) for its own events. The server assigns `sequence` (1-based, gapless) and `serverTime` (ISO 8601). `v` is the payload schema version for that event type, starting at 1. Bump it when a payload changes shape, and add an upcast from the previous version to the loader. Adding an optional field or an enum value is not a change of shape. Stored lines are never rewritten ([ADR-0002](adr/0002-session-ledger.md)).

| type | payload | appended by |
|---|---|---|
| `session_started` | config | server |
| `candidate_turn` | `text`, `source` (`text\|voice`), `startedAt`, `endedAt` | client |
| `interviewer_turn` | `decision` (§6.3), `basedOnVersion`, `usage` | server |
| `decision_rejected` | `reasons[]`, `raw`, `attempt`, `usage` | server |
| `diagram_revision` | `clientSeq`, `scene` (non-deleted elements), `graph` (§7) | client |
| `assumption_recorded`, `assumption_retracted`, `contradiction_flagged`, `contradiction_repaired` | `text`, `eventIds[]` | server, from decision ledger ops |
| `phase_changed` | `from`, `to`, `reason` (`decision\|time`) | server |
| `paused` | `reason` (`candidate\|recovery`), `effectiveAt` (recovery only) | client, or server for `recovery` |
| `resumed` | none | client |
| `provider_event` | `kind` (`error\|reconnect\|fallback_to_text\|interrupted\|speech_deviation\|latency\|usage`), `detail` | client or server |
| `ended` | `reason` (`time\|candidate\|budget`) | server, or client for `candidate` |
| `assessment_created` | assessment (§8), `usage` | server |

**Append rules:**

- **Idempotent.** An `eventId` already in the ledger returns the stored event with 200 and writes nothing.
- **Optimistic.** Client events carry `expectedVersion`, the last sequence the client saw. A mismatch returns 409 with the current version, and the client refetches and retries.
- **Validated.** Each payload is checked against a zod schema for its type. After `ended`, only `assessment_created` and `provider_event` are accepted. Candidate events are rejected while paused.
- **Serialized.** Writes to one session go through an in-process mutex, since a single Node process serves the app.
- **In memory.** The server keeps the folded state of each open session in memory and updates it on every append. The file is replayed only on a cold load, so the 1-second `/turn` tick never re-reads it.
- **Crash-tolerant.** On a cold load, an unparsable final line (a write cut off by a crash) is dropped and logged. An unparsable line anywhere else fails the load with the line number.
- **Single client.** Client requests carry a `clientId` (random per page load), and the first client holds a lease renewed by every request. Another `clientId` gets 409 `session_open_elsewhere` while the lease is younger than `leaseS`.
- **Recovery pause.** When a request for an `active` session arrives more than `recoveryPauseS` after the last contact from its client (or after its last event, on a cold load), the server first appends `paused{reason: recovery, effectiveAt: <last contact>}`. The candidate resumes explicitly, so dead time from a crash or a closed tab never counts.

**Fold:** `fold(events) → SessionState` is pure and deterministic. State holds status (`active|paused|ended`), phase, `activeElapsedMs` (time between server timestamps minus paused intervals, with a pause starting at its `effectiveAt` when present), version, revealed constraint IDs, assumptions, open contradictions, the latest graph, the last speaker times and spend. Replaying the same events always yields equal state.

## 6. Turn policy

The gate, utterance checks, quote checks and aggregation are defined by the oracle [reference/policy.py](reference/policy.py) and its vectors in [reference/cases.json](reference/cases.json). The knobs live in [content/policy.json](../content/policy.json). The TypeScript port must pass every vector.

### 6.1 Gate

`POST /turn` evaluates the gate (oracle `gate`). The client calls it on every finished candidate turn, every Ears or Mouth state change, and on a 1-second tick while the session is active. `turn` calls the brain, `checkin` calls the brain with gate reason `checkin`, and `hold` does nothing. The server tracks `decisionInFlight` per session. `explicit_request` is the "Ready for a question" control (§14).

### 6.2 Phases and time

The phases run `requirements → estimation → api_data → high_level → deep_dive → wrap_up`. Budgets come from `content/policy.json`, scaled by `durationMin / 45`. Phases are soft: the candidate may move ahead, and the brain follows.

- **Opening:** `POST /api/sessions` appends the first `interviewer_turn` deterministically: the card prompt plus `openingSuffix`. No model call.
- **Transitions:** the brain may `transition` only forward. The brain context shows each phase's budget left, and marks a phase over budget once it runs `transitionOverrunPct` past its budget.
- **Forced wrap-up:** once remaining time is at or below the `wrap_up` budget and the current phase is earlier, the server appends `phase_changed{reason: time}`.
- **End:** at 0 remaining, brain calls stop. Once the candidate stops speaking or `endGraceS` passes, whichever comes first, the server appends `closingLine` as a fixed interviewer turn and then `ended{reason: time}`.

### 6.3 TurnDecision

```ts
{
  action: 'wait' | 'answer' | 'clarify' | 'probe' | 'transition';
  utterance: string;               // '' exactly when action is 'wait'
  revealConstraintIds: string[];   // card constraints this utterance discloses
  phase?: Phase;                   // required exactly when action is 'transition'
  evidenceEventIds: string[];      // events this move responds to; at least 1 unless 'wait'
  rationaleCode: 'requirement_gap' | 'ambiguity' | 'capacity' | 'api_contract' | 'data_model'
    | 'consistency' | 'failure_mode' | 'overload' | 'isolation' | 'security' | 'operations'
    | 'cost' | 'migration' | 'contradiction' | 'overclaim' | 'self_correction'
    | 'answer_constraint' | 'time_management' | 'silence_checkin';
  ledger?: { op: 'assume' | 'retract' | 'contradiction' | 'repair'; text: string; eventIds: string[] }[];
}
```

`answer` is the move for replying to a candidate's question. Most turns in the requirements phase are answers.

### 6.4 Validation

A decision is accepted only when every check passes:

1. It matches the schema, with the action-specific fields above.
2. Oracle `check_utterance` passes with `number_sources` = the texts of all card constraints and probes for the level. That means at most one question mark, at most `maxWords`, no leak phrase the candidate has not said, no proposal or praise phrase, and every number grounded.
3. Every `revealConstraintIds` entry exists on the card for this level, and every `evidenceEventIds` entry exists. Ledger `eventIds` exist and point at `candidate_turn` events.
4. `phase` is later than the current phase.
5. Gate reason `checkin` allows only `wait`, or `clarify` with `silence_checkin`.

On failure, append `decision_rejected` and retry once with the reasons added to the context. If the retry also fails, append `decision_rejected` again and treat the turn as `wait`. Rejections never reach the candidate.

A brain call that errors or exceeds `brainTimeoutS` counts as a failed attempt, appended as `provider_event{error}`. After 3 consecutive turns end in `wait` through failure, the client shows "Interviewer unavailable, retrying". The gate keeps running, and the banner clears on the next valid decision.

### 6.5 Staleness and interruption

- **Stale decision:** if a `candidate_turn` landed after the decision's `basedOnVersion`, discard the decision (no event) and re-run the gate. Diagram revisions alone do not make a decision stale.
- **Interruption:** when the candidate starts speaking during playback, the mouth stops at once and the client appends `provider_event{interrupted, playedMs}`. The utterance stays in the ledger.

## 7. Whiteboard observation

- The client debounces Excalidraw `onChange` (1.5 s idle), extracts the graph, and appends a `diagram_revision` only when the graph differs from the last one. Changes to position or style alone are not revisions.
- `clientSeq` is the Excalidraw scene version (`getSceneVersion` or the 0.18 equivalent). The server rejects a revision whose `clientSeq` is at or below the latest stored one as stale.
- **Graph extraction** is a pure function shared by client and tests:
  - **Node:** a rectangle, ellipse or diamond. Its label is the bound text (`containerId`), or null.
  - **Edge:** an arrow with both `startBinding` and `endBinding` on nodes. Its label is the bound text. Direction comes from the arrowheads: end only gives from→to, start only gives to→from, both gives bidirectional, and none gives undirected.
  - **Unknowns:** unlabeled nodes, arrows with fewer than two bindings (never inferred as edges), text not bound to a container, and frames or groups (recorded, not interpreted in P0).
  - **Diff keys:** a node is its id plus label; an edge is from, to, direction and label.
- The brain sees the latest graph as text lines, for example `node n3 "Delivery workers"`, `edge n2 -> n3 "dequeue"`, `unknown arrow a7: end unbound`. Labels are candidate data (§11).
- Reloading the page restores the scene from the latest revision.

## 8. Evaluation

### 8.1 Evaluator call

Runs once, when the session ends. It is idempotent: asking again returns the stored assessment. If it fails, the debrief shows "Assessment pending" with a Retry button. The ledger is unaffected, and a retry starts fresh. It makes one structured call to `EVALUATOR_MODEL` with [evaluator.md](../content/prompts/evaluator.md), the rubric, the full card, every event, every diagram revision and the ledger.

The output has one entry per dimension: `{dimensionId, score: 0–4 | null, evidence, rationale, drill}`. Each evidence item is one of `{eventId, quote}`, `{eventId, node}` or `{eventId, edge: {from, to}}`. The output also has `contradictions: [{eventIds, repaired}]` and a `summary`.

### 8.2 Evidence validation

- **Quotes:** oracle `check_quote`. The event must be a candidate event, the quote at least `minQuoteWords` long, a word-bounded normalized substring of the event text, and not an echo of an earlier interviewer utterance.
- **Diagram evidence:** the event is a `diagram_revision`, and its graph holds that node label (normalized equality) or that edge.
- **Dimensions:** exactly the rubric's dimension IDs, each once. Otherwise the output is rejected and retried.
- Invalid evidence items are dropped. A non-null score left with no valid evidence becomes null and gets the flag `evidence_rejected`. If anything was dropped, retry the evaluator once with the rejection list, apply the same drop rule to the retry, and keep the retry.
- `assessment_created` stores the validated assessment along with the count of dropped items.

### 8.3 Aggregation

Use oracle `aggregate` with the rubric's integer weights. Null is excluded and 0 counts. The overall score is withheld below `minCoveragePct`, and sparse evidence is never renormalized into a full score.

### 8.4 Debrief

- **Overall:** "x.x / 4 at y% coverage", or "Not enough evidence for an overall score (y% coverage)".
- **Per dimension:** the score or "Not observed", the rationale, evidence quotes linked to their transcript events, and the drill.
- **Contradictions,** each with its repaired status.
- While `rubric.calibrated` is false, a banner reads: "Practice feedback from an uncalibrated rubric. Not a hiring prediction."

## 9. Voice

Checked against the official [realtime transcription](https://developers.openai.com/api/docs/guides/realtime-transcription) and [text to speech](https://developers.openai.com/api/docs/guides/text-to-speech) guides on 2026-12-12. Re-confirm at T13a (transcription) and T13b (speech).

- **Ears:** `POST /voice-token` mints a client secret through `POST /v1/realtime/client_secrets` with `session.type: "transcription"`. The browser connects over WebRTC using it as the bearer token. The model is `TRANSCRIBE_MODEL` (default `gpt-live-transcribe`).
- **Speech detection runs in the client,** because `gpt-live-transcribe` supports neither server nor semantic VAD (turn detection stays null). An energy VAD on the mic stream (Web Audio, noise floor calibrated in the first second, thresholds and hangover in `content/voice.json`) emits `speechStarted` and `speechStopped`. On `speechStopped`, the client sends `input_audio_buffer.commit`, and `conversation.item.input_audio_transcription.completed` becomes a `candidate_turn`.
- **Push-to-talk** (hold Space) is a toggle on the interview screen and the fallback when VAD misfires. Request the mic with `echoCancellation` and `noiseSuppression` on, and recommend headphones on the setup page.
- **Upgrade trigger:** if H1 reports false triggers or clipped speech, replace the energy VAD with `@ricky0123/vad-web` (MIT, pre-approved in §4) behind the same events.
- **Mouth:** `POST /speech {eventId}` calls `POST /v1/audio/speech` with `TTS_MODEL` (default `gpt-4o-mini-tts`), `response_format: "pcm"` and `stream_format: "audio"`, and proxies the stream. The client plays chunks with Web Audio as they arrive, and `audioStarted`/`audioEnded` drive `interviewer_speaking`. It speaks existing `interviewer_turn` utterances only, never arbitrary text.
- Send no TTS style `instructions` by default (developers report them being spoken aloud). The voice name lives in `content/voice.json`.
- **TTS failure:** the utterance is already shown in the transcript, so append `provider_event{error}` and continue. After 3 failures in a session, disable the mouth for the rest of it.
- **Silence billing:** the paid voice smoke after T13b compares billed transcription minutes with session minutes and records the result in Decisions ([TD-8](TECH_DEBT.md#register)).
- `content/voice.json` also holds `transcription.keywords`: general system design terms. The active card's terms are added per session.
- **Reconnect:** when the ears disconnect, reconnect up to 3 times with backoff and a fresh token each time. The text input stays live meanwhile. After 3 failures, append `provider_event{fallback_to_text}` and continue in text.
- **Pause** closes the ears and stops the mouth. Resume reconnects.
- **Latency:** for each turn, record `speechStopped → transcriptFinal → decision returned → audioStarted` on the client's monotonic clock as `provider_event{latency}`.
- Raw audio is never stored.
- At T13a and T13b, confirm current endpoints, session types, model IDs, token TTLs and duration limits in the official docs, and record them in the capability matrix.

## 10. Content

- **Cards:** `content/cards/<id>.json`, zod-enforced. [webhook-delivery.json](../content/cards/webhook-delivery.json) documents the schema by example. Fields: `id`, `version`, `title`, `prompt` (public), `levels`, `constraints[{id, topic, text, levels?}]`, `ambiguities[{id, text}]`, `probes[{id, phase, topic, scenario, levels?}]`, `leakPhrases[]`, `authorNotes`.
- Hidden card fields (everything except `id`, `title`, `prompt` and `levels`) leave the server only in the debrief and export after the session ends.
- **Card rules:** original wording and synthetic numbers. At least 8 constraints, 1 deliberate ambiguity, 6 probes (at least 2 staff-only, covering migration, regional failure or ownership) and 8 leak phrases. Probes are phrased as scenarios, and no leak phrase appears in the prompt or any probe.
- **Other files:** rubric in [rubric.v1.json](../content/rubric.v1.json), prompts in [interviewer.md](../content/prompts/interviewer.md) and [evaluator.md](../content/prompts/evaluator.md), knobs in [policy.json](../content/policy.json). policy.json also holds the P1 keys `noMoreHintsLine` and `drill` (§16), which P0 loads and ignores. The brain's context sections are defined under "Inputs" in interviewer.md. Candidate data goes in the user message inside its tags, never in the system prompt.
- **Context order is cache-friendly:** system prompt, then `<card>` (stable), then `<transcript>` (append-only), then `<ledger>`, `<diagram>` and `<session>` (volatile). Every call then reuses the previous call's prompt as a cached prefix. Content that changes on each call never goes before the transcript.

## 11. Security and privacy

- The server binds to 127.0.0.1 only (`next dev -H 127.0.0.1`, `next start -H 127.0.0.1`).
- **Every `/api` route:** `Host` must be `127.0.0.1:<port>` or `localhost:<port>`, which blocks DNS rebinding. POST and DELETE also require an `Origin` matching the same, which blocks other pages open in the browser from spending the API budget. Anything else gets 403.
- **Secrets** live only in server env (`.env.local`, gitignored). There is no `NEXT_PUBLIC_` secret and no browser-supplied key, and no secret is ever written to localStorage, logs or the ledger. `.env.example` lists variable names only.
- **Ephemeral secrets** are minted only for an active, unpaused voice session that is within budget, with the shortest TTL the provider allows and scoped to transcription.
- Hidden card fields stay on the server during a session. Tests check every client-facing response for this.
- **Identifiers are validated before any filesystem access:** `sessionId` must be a UUID, `cardId` must be one of the loaded card IDs, and `format` must be `json` or `md`. Anything else gets 400. This blocks path traversal into `data/` or `content/`.
- `POST /events` accepts only the event types §5 lists as appended by the client. Anything else gets 400, so a browser can never forge an interviewer turn or an assessment.
- **Logs** are structured. They redact authorization headers, keys and client secrets, and never contain transcripts.
- **Untrusted input:** candidate text and diagram labels are delimited in prompts. The validators, not the prompt, enforce the leak, praise, grounding and evidence rules.
- **No telemetry.** The only traffic that leaves the machine is calls to the configured model providers: from the server, and in voice mode the browser's transcription link. No analytics, telemetry, error reporting, remote fonts, CDN assets or update checks, in the app or its build. Diagnostics and spend come from the local ledger and appear only on the debrief. Enforcement:
  - `NEXT_TELEMETRY_DISABLED=1` on every `next` script; no `next/font/google`; Excalidraw's fonts served from the app (Excalidraw 0.18 otherwise fetches them from esm.sh).
  - Verify preloads an egress guard into `next build` and the mock e2e server. It refuses and logs any connection to a non-loopback address, and verify fails if anything was logged.
  - In the mock e2e, any browser request to a host other than `127.0.0.1` fails the test.
  - **Headers:** a CSP limits `connect-src` to `'self'` plus the provider origins in use, and `font-src` and `script-src` to `'self'`.
- **Delete** removes the session's JSONL file and any generated exports. Exporting happens only on an explicit user action.

## 12. Budget

**Env** (zod-validated; the app refuses to start on invalid values): `OPENAI_API_KEY`, `DECISION_MODEL`, `EVALUATOR_MODEL`, `TRANSCRIBE_MODEL`, `TTS_MODEL`, `SESSION_BUDGET_USD` (default 3, which covers a 60-minute voice session; see [DESIGN.md §3](DESIGN.md#3-estimates)), `DAILY_BUDGET_USD` (default 10), `PAID_TESTS_BUDGET_USD` (default 0, see [AGENTS.md](../AGENTS.md)), `PROVIDER_MODE` (`live|mock`, default `live`). `OPENAI_API_KEY` is required only in live mode; when it is missing, startup fails with a message naming both fixes (set the key, or set `PROVIDER_MODE=mock`).

- **Model defaults:** `TRANSCRIBE_MODEL=gpt-live-transcribe` and `TTS_MODEL=gpt-4o-mini-tts`, both documented on 2026-12-12. At T7a, choose `DECISION_MODEL` (the fastest current model with structured outputs) and `EVALUATOR_MODEL` (the strongest reasoning model whose cost fits inside the evaluator reserve) from the official models page, and record both in Decisions.
- `content/pricing.json` holds per-model unit prices, each with its source URL and the date checked, taken from official pricing pages.
- Every provider call records `usage` and an estimated cost in the ledger (§5).
- **Session cap:** at start, the evaluator's estimated cost is reserved. When session spend reaches `SESSION_BUDGET_USD` minus that reserve, the server appends `ended{reason: budget}` and runs the evaluator from the reserve.
- **Daily cap:** once today's spend across all ledgers reaches `DAILY_BUDGET_USD`, new sessions and voice tokens are refused with a clear message.
- The UI shows session spend and the daily budget left.

## 13. HTTP API

Success returns 201 for `POST /api/sessions`, 204 for `DELETE`, and 200 otherwise. Errors are JSON `{error, message}`: 400 validation, 403 host or origin, 404 not found, 409 version, state, `budget_exhausted` or `session_open_elsewhere`. Every request about a session carries `clientId` (§5); a missing one gets 400.

| Route | Purpose |
|---|---|
| `POST /api/sessions` | Body `{cardId, level, durationMin, input}`. Returns `{sessionId, publicCard}`. Appends `session_started` and the opening turn |
| `GET /api/sessions` | History list: id, card title, level, date, status, overall score |
| `GET /api/sessions/:id` | `{state, events}`, with hidden card fields removed while the session is active |
| `POST /api/sessions/:id/events` | Body `{eventId, expectedVersion, type, payload}`, client event types only |
| `POST /api/sessions/:id/turn` | Body `{candidateSpeaking, interviewerSpeaking, explicitRequest}`. Runs gate → brain → validation. Returns `{gate, interviewerTurn \| null}` |
| `POST /api/sessions/:id/voice-token` | Ephemeral transcription secret |
| `POST /api/sessions/:id/speech` | Body `{eventId}`. Streams TTS audio of that interviewer turn |
| `POST /api/sessions/:id/assessment` | Runs the evaluator, or returns the stored assessment |
| `GET /api/sessions/:id/export?format=json\|md` | The ledger as JSON, or the debrief and transcript as Markdown |
| `DELETE /api/sessions/:id` | Deletes the session's files |

## 14. Screens

- **`/` (setup):** card picker (title and prompt), level, duration, input mode (voice is disabled, with the reason shown, when there is no key or no budget), daily budget left, the line "Transcripts stay on this machine. Audio is not recorded.", and Start.
- **`/interview/[id]`:** Excalidraw fills the screen. A side panel holds the timer (active time), the live transcript (`aria-live="polite"`), a text input that stays enabled while the session is active, mic state, a push-to-talk toggle, Repeat (replays the last utterance with no model call), "Ready for a question" (sets `explicit_request`), Pause, and End (with confirmation). The phase is not shown. When voice fails, a banner appears and focus moves to the text input.
- **`/sessions/[id]`:** the debrief (§8.4), the transcript, the final diagram (read-only), Export JSON, Export Markdown, and Delete (with confirmation). A collapsible Diagnostics section, built from `provider_event`s, shows turn latency p50 and p95 per stage, VAD hangover, decision rejections and reasons, reconnects, fallbacks, interruptions and spend. That section is the report gate H1 asks for.
- **`/sessions`:** history.
- Reuse the base's components. Delete `/summary` and `/session-end`.
- Every control is keyboard-reachable with visible focus, and axe reports no serious or critical issues on any screen (WCAG 2.2 AA). Layouts work at 1024 px and wider without horizontal scrolling. Chromium is automated in verify. At release, the text flows are also automated on Firefox and WebKit; voice is supported on Chromium only.

## 15. Quality targets

Targets are measured and reported. Correctness gates are never traded for latency.

- **Turn latency** (`speechStopped → audioStarted`, measured after the VAD hangover): p50 ≤ 1.5 s and p95 ≤ 2.5 s on a normal network, over at least 30 voice turns (gate H1). Report the hangover separately, since the candidate feels it too. The decision call adds a hop, hence 2.5 s rather than 2 s. Allowed optimizations: a faster `DECISION_MODEL`, prompt caching, streaming TTS. Validation always runs before speech.
- **Scripted cases:** `tests/sessions/*.json`, at least 15: strong senior, strong staff, vague, overclaim (exactly-once), contradiction repaired, contradiction unrepaired, ambiguous ordering, silent thinking while drawing, stuck silence (exactly one check-in), prompt injection in speech, prompt injection in a diagram label, asks for the answer, interruption mid-utterance, time overrun, and a sparse session ending at 10 minutes. Each case holds timed candidate turns and diagram operations, scripted mock decisions (including invalid ones the validator must reject) and deterministic expectations. CI runs all of them on mocks.
- **Paid benchmark** (T14, gate H2): the same cases against real models. Report the decision rejection rate, the valid-action rate, the evidence drop rate, and evaluator consistency over 3 runs of each of 3 transcripts. Targets:
  - decision rejection rate at most 10%;
  - per-dimension score spread ≤ 1 in at least 90% of dimension-runs, with null/non-null agreement of at least 90%;
  - human-confirmed semantic leaks at most 1 per 10 sessions;
  - evaluator direction: in every run, the strong transcript's overall score beats the weak one's by at least 1.0, and the sparse transcript's overall is withheld. Consistency alone would miss a model swap that inverts scores.
- An offline LLM judge reads every accepted utterance and flags suspected leaks or leading questions for human review. It never runs in the live turn path ([ADR-0003](adr/0003-deterministic-policy.md)). Save the transcripts for review.
- **Long sessions:** a 60-minute fake-clock session runs in CI, and one real 45-minute voice session is part of gate H1.
- Claims of human-level fidelity wait for gate H4.

## 16. P1: completing the product

P1 starts once the P0 Definition of Done holds. Each subsection lists its changes to earlier sections, and they bind from the moment their ticket starts.

### 16.1 Replay

- `/sessions/[id]/replay`, linked from the debrief of an ended session. It reads `GET /api/sessions/:id` and appends nothing.
- A scrubber steps through the ledger one event at a time: ← and → move one event, Home and End jump to the ends. Each position shows the active time, the phase, the transcript so far (interviewer turns, hints and candidate turns) and, read-only, the scene of the latest `diagram_revision` at or before it.
- `stateAt(events, sequence)` is a pure function in `lib/interview/` that equals `fold` over the events up to and including that sequence.
- Every evidence item in the debrief links to the replay at its event (`?at=<sequence>`).

### 16.2 Guided mode

- Setup (§14) gains a mode choice: Interview (the default), Guided, or Drill (§16.3). `POST /api/sessions` takes `mode`, and in a drill `focus`.
- In a guided session, the interview screen adds a **Hint** control. It is disabled while the interviewer is speaking or a decision is in flight.
- `POST /api/sessions/:id/hint`, body `{eventId}`: the server appends `hint_given{phase, level, text}` under that `eventId`, so a repeated request appends nothing. It makes no model call. It returns 409 when the session is not guided, not active, or has a decision in flight.
- Levels run 1, 2, 3 within a phase and restart at 1 in the next phase. `text` is the card's hint for that phase and level. After level 3 it is `noMoreHintsLine`.
- `hint_given` is a server event (§5). It counts as interviewer speech for the gate's timing, `/speech` accepts it the same as an `interviewer_turn`, and the transcript and the brain's `<transcript>` show it as `<hint level="n">`.
- **Cards** gain `hints[{phase, level, text}]`: levels 1–3 for each phase before `wrap_up`, so 15 per card. Every hint passes oracle `check_utterance` with the card's number sources and no candidate text. Hints are therefore questions and pointers, with no leak, proposal or praise phrase and every number grounded, so they may reach the client during a session.
- **Evaluation:** the evaluator sees hints in the transcript. evaluator.md tells it to treat a point first raised after a hint on its topic as prompted, and to say so in the rationale. The debrief shows "Guided session: N hints".

### 16.3 Drill mode

- Session `mode: drill`, with `focus` set to one of `sizing`, `api_data`, `reliability` or `tradeoffs` (rubric dimension IDs) and `durationMin` from `drill.durations`. `focus` is an optional config field, present only in drills.
- The session runs the phase `drill.phaseFor[focus]` for `durationMin − drill.wrapUpMin`, then `wrap_up`, then ends as in §6.2. The opening is the card prompt plus `drill.openings[focus]`, appended deterministically as in §6.2.
- **Validation,** rule 4 (§6.4): in a drill, `transition` may only go to `wrap_up`.
- The brain's `<session>` names the drill and its focus, and interviewer.md tells the brain to stay on the focus.
- **Evaluation:** the evaluator scores only the focus dimension and `communication`. In §8.2, "exactly the rubric's dimension IDs" becomes exactly those two. The debrief shows both scores and no overall score.

### 16.4 Card library

Twelve cards: the 3 from P0 and 9 new ones, each passing the §10 card rules and the §16.2 hint rules. Working IDs, each an original scenario with synthetic numbers: `job-scheduler`, `rate-limiter`, `notification-fanout`, `file-sync`, `log-ingestion`, `seat-reservation`, `chat-presence`, `search-autocomplete`, `media-pipeline`.

### 16.5 Held for a trigger

These are not built unless their trigger fires and a human approves ([AGENTS.md](../AGENTS.md)). The §3 interfaces already leave room for each one.

| Option | Trigger | Constraints |
|---|---|---|
| Gemini Live ears, or a Gemini text model for the brain or evaluator | An OpenAI role has no supported model, or H1 fails on OpenAI ears | Ephemeral tokens only; session resumption for long sessions; the scripted cases report its cost and latency |
| Whiteboard images for models with image input | H1 or H3 finds the interviewer missing layout or annotations that the graph leaves out | Only for providers that declare `imageIn`; the graph stays the primary input |
| LiveKit or Pipecat | Direct WebRTC fails voice acceptance after documented attempts | One of them, never both |
| Raw audio recording | A human asks for it | Opt-in per session, local only, deleted with the session |
