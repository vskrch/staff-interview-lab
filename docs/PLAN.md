# Staff Interview Lab: plan

Tickets run in order, and each one cites the [SPEC](SPEC.md) sections it implements. A ticket is **done** when `npm run verify` is green (from T2 on) and every Accept item has evidence in [PROGRESS.md](../PROGRESS.md): the command that was run and its result. Tickets marked **[review]** also need a fresh-context review ([AGENTS.md](../AGENTS.md)).

## Definition of Done (P0)

1. On a fresh clone, `npm ci && npm run verify` is green. After `cp .env.example .env.local` and setting the key, `npm run dev` serves on `127.0.0.1:3000`.
2. Every ticket from T1 to T15 (including T7a, T7b, T13a and T13b) is done, or waiting only on a human gate.
3. A Playwright run on mocks covers setup → text interview with whiteboard → end → validated debrief → export → delete.
4. A 60-minute fake-clock session ends on time after a wrap-up, and replaying its ledger reproduces equal state.
5. All 15 or more scripted cases pass on mocks.
6. The client-bundle secret scan is clean and the security tests are green.
7. `docs/RELEASE_REPORT.md` marks every Accept item verified (command and result) or pending (with its gate), and includes the capability matrix and known limits.

## Human gates

For each gate, the loop prepares what the human needs (a script, checklist or data) and records it under Needs human in PROGRESS.md, then keeps working. Only a human marks a gate passed.

- **H1 Real voice.** A human runs one 10-minute and one 45-minute voice session on Chrome with a real mic, then pastes the app's latency report into PROGRESS.md. The report notes any VAD false triggers, clipped speech, or the interviewer's own audio triggering the mic, which decides the §9 upgrade trigger.
- **H2 Paid runs.** A human sets `OPENAI_API_KEY` and `PAID_TESTS_BUDGET_USD` in `.env.local`. The paid voice smoke after T13b and T14's benchmark wait for this.
- **H3 Card review.** A human, ideally an experienced interviewer, reviews the cards in `content/cards/` (3 in P0, 12 after T19) for realism and difficulty. They already pass the mechanical card rules, so this gate does not block the loop.
- **H4 Calibration.** At least 3 qualified interviewers blind-score at least 5 recorded sessions, and their scores are compared with the evaluator's. Only after that may `rubric.calibrated` become true.
- **H5 Security review** before any exposure beyond loopback. This is outside P0.

## Tickets

### T1 Baseline import
Deps: none. Cites §2, §4.
- Run `git init -b main` and commit the kit as it is.
- Copy loadout @ `01500804e586c80ec604d3456a73ddc27d0504b0` into the repo root, leaving out its `.git/`, `README.md`, `CONTRIBUTING.md` and `.github/copilot-instructions.md`. Merge its `.gitignore` into the existing one. Put its LICENSE text and the commit SHA in `THIRD_PARTY_NOTICES.md`.
- Declare `zustand` and `@openai/agents-realtime` at their locked versions. Pin Node 26 in `.nvmrc` and `engines`.
- Strip tracking and remote assets (SPEC §11, no telemetry): remove `@vercel/analytics`, `@vercel/speed-insights` and their components in `app/layout.tsx`; replace `next/font/google` with a system font stack; cut the metadata to a title and description; prefix every `next` script with `NEXT_TELEMETRY_DISABLED=1`.
- Run `npm ci`, `npm run build`, `npm test` and `npm audit --omit=dev`. Patch high and critical advisories within the same minor version where possible. Take the latest patch of each pinned minor (for example Excalidraw 0.18.1) unless a test breaks (TD-10).
- Write `docs/REUSE_MAP.md` with one row per upstream file: path, symbols, decision (retain, refactor, replace or delete), reason, and the ticket that acts on it.

Accept:
- On a clean clone, `npm ci && npm run build && npm test` exits 0.
- REUSE_MAP covers every upstream file in `app/`, `components/`, `lib/` and `utils/`.
- No source file or `package.json` mentions `@vercel/` or `next/font/google`, and every `next` script sets `NEXT_TELEMETRY_DISABLED=1`.
- There are no high or critical production advisories, or each remaining one is listed in PROGRESS.md with its reason.

Fallback: if the base still won't build after 3 distinct fix attempts, scaffold `create-next-app` at the same Next and React versions, port the files REUSE_MAP marks retain, and log the decision.

### T2 Quality gate
Deps: T1. Cites §4.
- Add the tsconfig flags, an ESLint flat config (typescript-eslint `strictTypeChecked` plus Next), Prettier, and `npm run verify` with every §4 step that exists so far. T8 adds e2e to it.
- Write `scripts/deny-egress.cjs`, preloaded through `NODE_OPTIONS=--require` into `next build` in verify. It refuses and logs any outbound connection to a non-loopback address, and verify fails if the log is not empty.
- Write `scripts/scan-bundle-secrets.mjs <dir>`. It fails on `sk-`, `sk-proj-`, `AIza`, `-----BEGIN`, or a reference to any env name ending in `KEY`, `SECRET` or `TOKEN`. Verify runs it on `.next/static`.
- Update `.github/workflows` to run verify on push and pull request, with Node taken from `.nvmrc`.
- Add Jest `coverageThreshold` per [TESTING §3](TESTING.md#3-coverage-targets), and an ESLint rule that forbids React and Next imports under `lib/interview/`.
- Add `scripts/check-annotations.mjs` to verify. It fails on an `eslint-disable` without a `-- reason`, and on a `TODO` or `FIXME` without a TD ID ([TECH_DEBT](TECH_DEBT.md), TD-6). Fix or annotate the two reasonless upstream suppressions.

Accept:
- `npm run verify` is green, with zero lint warnings. Its wall time is recorded in PROGRESS.md.
- A Jest test runs the scanner on a fixture directory holding a fake `sk-proj-` string and expects a non-zero exit, then on a clean fixture and expects 0.
- A fixture file under `lib/interview/` that imports `react` fails lint.
- Under the egress guard, a fixture script that fetches `https://example.com` fails and is logged, and `next build` logs nothing.
- `check-annotations` fails on fixtures with a reasonless `eslint-disable` and with a bare `TODO`, and passes on annotated ones.

### T3 Credentials and local hardening [review]
Deps: T2. Cites §11, §12 (env schema).
- Delete every use of `NEXT_PUBLIC_OPENAI_API_KEY`, the client API-key modal, and the `body.apiKey` path. Remove `/api/realtime` and its inherited tests, which assert the browser-key and `NEXT_PUBLIC_` behavior (TD-2). T13a replaces the route.
- Add a zod env schema loaded at startup, a middleware Host/Origin check, `-H 127.0.0.1` in the dev and start scripts, a redacting structured logger, and a rewritten `.env.example`.

Accept:
- Tests show: a POST with a foreign Origin gets 403; a POST with no Origin gets 403; a DELETE with a foreign Origin gets 403; Host `evil.example:3000` gets 403; `localhost` and `127.0.0.1` pass; a missing or invalid env value fails startup naming the variable; with `PROVIDER_MODE=mock`, startup succeeds with no key; in live mode, a missing key fails startup with a message naming both fixes; the logger redacts a key nested in an object.
- A test reads `package.json` and checks that the dev and start scripts bind `127.0.0.1`.
- The bundle scan is clean, and `git grep NEXT_PUBLIC_OPENAI` finds nothing.

### T4 Policy port
Deps: T2. Cites §6.1, §6.4, §8.2, §8.3.
- Port `docs/reference/policy.py` to `lib/interview/` (normalize, gate, checkUtterance, checkQuote, aggregate), reading the knobs from `content/policy.json`.
- Add a Jest suite that loads `docs/reference/cases.json` and runs every vector.

Accept: every vector passes in TypeScript, and verify runs both the TypeScript and the Python suites.

### T5 Session ledger [review]
Deps: T2. Cites §3 (Clock), §5, §13 (sessions, events, delete).
- Add the event zod schemas, the JSONL store with a per-session mutex, append (idempotent, optimistic, state checks), `fold`, and `Clock`.
- Add the routes `POST`/`GET /api/sessions`, `GET /:id`, `POST /:id/events` and `DELETE /:id`.
- Refactor the Zustand store into a read-only projection of server state.

Accept, as unit tests:
- A duplicate `eventId` returns the stored event and writes one line.
- A stale `expectedVersion` gets 409.
- A candidate event after `ended` is rejected.
- A paused interval is excluded from `activeElapsedMs`.
- `fold` run twice on the same events gives deep-equal results.
- A new store instance (a simulated restart) lists and reads existing sessions.
- 50 concurrent appends produce gapless sequences.
- A truncated final line is dropped on load and logged, while a corrupt middle line fails the load and names the line.
- A second `clientId` gets 409 `session_open_elsewhere` while the lease is fresh, and takes over once it expires.
- With the fake clock, a request arriving after `recoveryPauseS` of silence appends `paused{recovery}` with `effectiveAt` at the last contact, and `activeElapsedMs` excludes the gap.
- `/turn` ticks after a cold load do not re-read the file (asserted with a spy on the store).
- A fixture ledger written with an older `v` of one event type loads through its upcast and folds to the expected state, and the stored file is left byte-identical.
- A candidate event while paused is rejected, and `POST /events` with a server-only type (`interviewer_turn`, `assessment_created`) gets 400. So does a client `ended` with any reason but `candidate`, or a client `paused` with reason `recovery`.
- A non-UUID `sessionId` gets 400 without touching the filesystem (checked with a spy).
- Property test: for at least 20 seeds, the in-memory state after appending a generated event sequence equals `fold` of the file after a cold load ([TESTING §6](TESTING.md#6-patterns)).
- The route contract table covers these routes: success codes, error shape, and a missing `clientId` getting 400.

### T6 Content
Deps: T5. Cites §10.
- Add zod schemas and a loader for cards, rubric, prompts and policy, with validation at startup, content hashes, and the public card projection. The 3 cards already exist in `content/cards/`. Edit them only to fix a schema error, and log it in Decisions.
- Add `scripts/lint-cards`, which checks the §10 card rules mechanically, plus unique IDs, valid phases, and every probe passing `checkUtterance` at each level. Verify runs it.

Accept:
- All content files are valid, and a corrupted fixture fails startup naming the file and field.
- During an active session, a test that walks every client-facing route finds no hidden card field.
- All 3 cards pass `lint-cards`.
- `session_started` records the version and hash of each content file, and editing a file changes its hash.
- An unknown or path-like `cardId` (for example `../policy`) gets 400.

### T7a Brain adapter and context [review]
Deps: T3, T4, T6. Cites §3 (`TextModel`), §10 (context order), §12 (env, model defaults).
- Add the `TextModel` interface with a scripted `mock` and an `openai` implementation using structured outputs. Confirm the current SDK API in the official docs. Choose `DECISION_MODEL` and `EVALUATOR_MODEL` per SPEC §12, and log them in Decisions.
- Add the context builder: interviewer.md plus the tagged sections, in the §10 order.

Accept:
- Contract test for the `openai` `TextModel`: with `fetch` stubbed, the request matches a fixture from the docs and a docs response fixture is parsed.
- A model-not-found error from the provider surfaces as a message naming the env var to change (TD-4).
- For two consecutive brain calls, the second context starts with the whole of the first context up to the end of its `<transcript>` (the cache-prefix test, SPEC §10).
- Candidate text appears only inside the user message's tags, never in the system prompt.

### T7b Turn loop and scripted sessions [review]
Deps: T7a. Cites §6, §15 (scripted cases).
- Add `POST /turn`: gate → brain → validate → retry once → append. Include ledger ops, phase handling, the deterministic opening and closing, the end at time with grace, the stale-decision discard, and `decisionInFlight`.
- Add the scripted-case runner in `tests/sessions/` ([TESTING §4](TESTING.md#4-scripted-session-format)), with the 12 cases that need neither diagram nor voice. T9 and T13b add the other 3.

Accept:
- A 60-minute fake-clock session runs in under 10 s: it enters `wrap_up` by the time the remaining time equals the wrap-up budget, ends with reason `time`, and makes no brain call after time.
- Replaying that ledger through `fold` gives equal state.
- Every scripted case passes: invalid mock decisions are rejected with the expected reasons and never appended as `interviewer_turn`, stale decisions are discarded, and check-ins happen only when the gate allows.
- A mock brain that hangs past `brainTimeoutS` counts as a failed attempt. 3 consecutive failed turns set the "interviewer unavailable" flag, and the next valid decision clears it.
- Validator rules 1, 3, 4 and 5 (SPEC §6.4) each have a passing and a failing case: missing `phase` on a transition, `utterance` on a wait, an unknown constraint ID, a staff-only constraint at senior level, a missing evidence ID, a ledger event ID that isn't a `candidate_turn`, a backward phase, and a `probe` during a check-in.
- After a rejection, a second failure yields `wait`, with exactly 2 `decision_rejected` events.
- Two concurrent `/turn` calls make exactly 1 brain call. Creating a session makes 0 brain calls.
- At time, the closing line comes before `ended`. Both grace branches are covered: the candidate stops speaking, and `endGraceS` runs out while they are still speaking.
- A 30-minute session scales the phase budgets by 30/45.
- A diagram revision alone doesn't make an in-flight decision stale.
- The context for each scripted case matches its snapshot.
- With 10,000 events in memory, the `/turn` handler's p95 is under 50 ms.

### T8 Text interview UI (tracer bullet)
Deps: T7b. Cites §13, §14, §3 (mock badge).
- Build the setup and interview pages in text mode. Delete `/summary`, `/session-end` and the fake scores.
- Add a Playwright config (fail-on-flaky on, retries per [TESTING §2](TESTING.md#2-rules)) running against `next start` with `PROVIDER_MODE=mock` under the egress guard, and add e2e with axe to verify. Any browser request to a host other than `127.0.0.1` fails the test.
- Delete the base's voice-agent modules, which the new interview page leaves unused, along with its 30-minute cap and 8-minute rotation, and remove `@openai/agents` and `@openai/agents-realtime` (TD-9). T13a builds voice from the SPEC.

Accept:
- e2e: create a session → see the opening utterance → send 3 text turns → interviewer replies appear → pause and resume → end → land on `/sessions/[id]`. The mock badge is visible throughout.
- The same flow passes using only the keyboard.
- "Ready for a question" sends `explicitRequest` and gets a turn without waiting for the debounce.
- Canary e2e ([TESTING §6](TESTING.md#6-patterns)): the key canary is absent from the bundle, all responses, `localStorage`, `data/` and the server log. The transcript canary is absent from the server log.
- axe finds no serious or critical issues on setup and interview, and neither page scrolls horizontally at 1024 px.
- In a live-mode build, the mock test hooks are undefined.
- Setup shows "Transcripts stay on this machine. Audio is not recorded."
- With a mock brain that keeps failing, the interview screen shows "Interviewer unavailable, retrying", and the banner clears on the next valid decision.
- Opening the same session in a second tab shows that it is open elsewhere, and the first tab keeps working.
- The e2e run logs no server egress and no non-loopback browser request, and a fixture page that loads a remote image fails that check.
- `package.json` lists no `@openai/agents*` package, and no source file imports one (TD-9).

### T9 Whiteboard observation
Deps: T8. Cites §7, §11 (no telemetry).
- Build graph extraction, the debounced `diagram_revision` append, and scene restore.
- Serve Excalidraw's fonts locally: a `postinstall` script copies `node_modules/@excalidraw/excalidraw/dist/prod/fonts` to `public/excalidraw-assets/fonts` (gitignored), and the page sets `window.EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/"` before Excalidraw loads.

Accept:
- The whiteboard e2e passes the egress checks, and its font requests go to `/excalidraw-assets/fonts/`.
- Unit tests for graph extraction: adding, renaming and deleting a node; undo restores the previous graph; all 4 arrowhead combinations; a dangling arrow becomes an unknown and never an edge; free text becomes an unknown; a change to position or style alone produces no revision; a stale `clientSeq` is rejected.
- e2e: drawing two labeled boxes joined by a bound arrow puts the edge in the ledger, and a reload restores the scene.
- The scene fixtures used by the unit tests are exported from the real editor through Playwright and committed.
- With fake timers, edits within 1.5 s of each other produce one revision. The graph-to-text rendering matches its snapshot.
- Scripted cases "silent thinking while drawing" and "prompt injection in a diagram label" pass.

### T10 Evaluator and debrief [review]
Deps: T9. Cites §8, §14 (debrief).
- Build the evaluator call, evidence validation, aggregation and the debrief page.

Accept:
- Unit tests: a fabricated quote, an interviewer quote, an echo quote, an unknown event and a missing diagram label are each dropped. A non-null score left with only bad evidence becomes null with `evidence_rejected`. A wrong or incomplete dimension set is rejected. There is at most one retry. A sparse session withholds the overall score.
- e2e: session → end → the debrief shows evidence for each dimension, linked to transcript events, the contradictions with their repaired status, the final diagram read-only, and the uncalibrated banner.
- e2e: with an evaluator mock that fails, the debrief shows "Assessment pending", and Retry produces the assessment once the mock recovers.
- A second `POST /assessment` returns the stored result with no model call.
- e2e: a sparse session's debrief shows "Not enough evidence for an overall score", and axe finds no serious or critical issues on the debrief.

### T11 History, export, delete
Deps: T10. Cites §11 (delete), §13, §14.
- Build the history page, JSON and Markdown export, and delete.

Accept:
- e2e, the whole P0 journey on mocks (Definition of Done item 3): setup → text interview with a whiteboard edit → end → validated debrief → export both formats → delete.
- The list still shows sessions after the e2e restarts the server.
- The JSON export round-trips through `fold`.
- The Markdown export contains the debrief and the transcript.
- Delete removes the files (the test checks the filesystem), and the session leaves the list.
- An export `format` other than `json` or `md` gets 400. axe finds no serious or critical issues on the history page.

### T12 Budget
Deps: T10. Cites §12, §14 (spend).
- Add `content/pricing.json`, a cost estimate on every provider event, the evaluator reserve and session cap, the daily cap, and the spend display.

Accept, with mock usage:
- A session that reaches budget minus reserve ends with reason `budget` and still gets an assessment.
- The daily cap blocks new sessions and voice tokens with a clear message.
- `content/pricing.json` has a source URL and a date checked for each model.
- The interview screen shows session spend, and setup shows the daily budget left.
- Every event recording a provider call carries `usage` and an estimated cost.
- With the fake clock 91 days past a price's date checked, startup and Diagnostics show a stale-pricing warning (TD-7).
- With the fake clock crossing local midnight, the daily spend resets.

### T13a Ears [review]
Deps: T12. Cites §3 (Ears), §9 (ears, VAD, push-to-talk, reconnect), §11 (ephemeral secrets), §13 (voice-token).
- Confirm the current official docs first (SPEC §9, last bullet). Build Ears (`openai-transcription` and `mock`) with client energy VAD and push-to-talk, the voice-token route, reconnect with text fallback, and `content/voice.json` (VAD thresholds, hangover, keywords).

Accept, automated on mocks:
- Unit tests feed the VAD synthetic audio frames (silence, a steady tone above the calibrated floor, short clicks) and check that it emits start and stop with the configured hangover, and ignores clicks shorter than its minimum speech duration.
- e2e: holding Space in push-to-talk mode commits exactly one turn.
- Mock speech becomes a `candidate_turn` and gets an interviewer reply.
- An ears disconnect reconnects, and 3 failures show the banner and continue in text. A voice failure moves focus to the text input.
- The voice token is refused while paused, after end, or over budget.
- Contract test with `fetch` stubbed: the token request sends `session.type: "transcription"` and the keywords from `voice.json` plus the card's terms. A model-not-found error for `TRANSCRIBE_MODEL` names the env var (TD-4).
- The e2e finds no long-lived key in any browser request.
- Pause closes the ears.
- The mic is requested with `echoCancellation` and `noiseSuppression` on (unit test with a stubbed `getUserMedia`).
- In live mode, setup disables voice and shows why when there is no key or the daily budget is spent, and it recommends headphones.
- After a voice e2e, `data/` holds only `.jsonl` files, with no audio payloads in any event.

### T13b Mouth [review]
Deps: T13a. Cites §3 (Mouth), §6.5 (interruption), §9 (mouth, TTS failure, latency), §13 (speech), §14 (Repeat, Diagnostics).
- Build Mouth (`openai-tts` and `mock`) with streaming PCM playback, the speech route, interruption, Repeat, latency instrumentation, and the debrief Diagnostics section.
- Add the scripted case "interruption mid-utterance".
- Write `npm run smoke:voice`, the paid voice smoke described below. It refuses to run when `PAID_TESTS_BUDGET_USD` is 0, and stops once spend reaches it.

Accept, automated on mocks:
- Interviewer audio plays for each accepted turn.
- Candidate speech during playback stops it and logs `interrupted`.
- `/speech` refuses any `eventId` that is not an `interviewer_turn`.
- 3 TTS failures disable the mouth while the session continues in text.
- Pause stops the mouth. Repeat replays the last utterance with 0 brain calls.
- Contract test with `fetch` stubbed: the TTS request sends `response_format: "pcm"`, `stream_format: "audio"` and no `instructions`. A model-not-found error for `TTS_MODEL` names the env var (TD-4).
- A unit test of the PCM playback scheduler shows chunks are scheduled back to back, without gaps or overlaps.
- The debrief Diagnostics section (SPEC §14) shows latency per stage, rejections, reconnects and spend from the mock session.
- With `PAID_TESTS_BUDGET_USD=0`, `npm run smoke:voice` exits non-zero before making any network call.

Paid smoke (gate H2), after T13b: `npm run smoke:voice` runs one scripted 2-minute voice session against the real providers, using Chromium's fake audio input from a WAV file generated by TTS in the same run. Report latency, cost, and billed transcription minutes compared with session minutes (SPEC §9, silence billing; TD-8). Then record H1 in Needs human.

### T14 Benchmark runner
Deps: T13b. Cites §15.
- Build `npm run bench` and the offline leak judge.

Accept:
- `npm run bench` runs every scripted case against the configured providers and produces a report on mocks, including the offline leak-judge step with a mock judge.
- With H2 granted, it writes `docs/BENCHMARK.md` with the §15 metrics against their targets (including the evaluator direction check), the spend, and the judge-flagged utterances listed for human confirmation.
- It refuses a paid run when `PAID_TESTS_BUDGET_USD` is 0, and stops once spend reaches it.

### T15 Release [review]
Deps: T11, T14. Cites §11 (headers), §14, §15, Definition of Done.
- Add the CSP and security headers. Re-run `npm audit`. Confirm there are at least 15 scripted cases.
- Put the app's own section at the top of README.md: what it is, a quick start on mocks that needs no key, commands, configuration (pointing to `.env.example`), privacy and limits. Keep the operator sections below it.
- Write `docs/RELEASE_REPORT.md` with the capability matrix.

Accept:
- Every Definition of Done item is checked, with evidence.
- The text-mode e2e flows pass on Firefox and WebKit.
- `npm run verify` finishes in under 10 minutes, and the release report records its time.
- The capability matrix is generated from the capabilities each provider implementation declares, mocks included.
- On a fresh clone, running the README quick start's commands in order serves the setup page with the mock badge, with no key set.
- A test checks the CSP: `connect-src` allows only `'self'` and the provider origins, and `font-src` and `script-src` only `'self'`.
- The release report includes the coverage summary, every open [TECH_DEBT](TECH_DEBT.md) item with its trigger, and the model IDs with their check dates and any known shutdown dates (TD-4).

## P1: completing the product

Starts once the P0 Definition of Done holds. The contracts are in [SPEC §16](SPEC.md#16-p1-completing-the-product).

### Definition of Done (P1)

1. The P0 Definition of Done still holds.
2. Every ticket from T16 to T20 is done, or waiting only on a human gate.
3. Playwright on mocks covers: a guided session with 4 hint requests in one phase (levels 1, 2 and 3, then the no-more-hints line); a 10-minute sizing drill ending in a two-score debrief; and the replay of an ended session, opened from an evidence link.
4. All 12 cards pass the card and hint rules.
5. At least 19 scripted cases pass on mocks.
6. `docs/RELEASE_REPORT.md` and the README cover the P1 features.

### T16 Session replay
Deps: T15. Cites §16.1, §14.
- Add `stateAt` and the replay page. Link every debrief evidence item to it.

Accept:
- `stateAt(events, s)` equals `fold` of the prefix for every `s` in the 60-minute fake-clock ledger.
- With a 10,000-event ledger, `stateAt` for one scrub step has a p95 under 50 ms.
- e2e: an evidence link opens the replay at its event, showing that moment's transcript and scene. ← and → step one event. The replay page sends no POST request.
- The replay works by keyboard alone, and axe finds no serious or critical issues on it.

### T17 Guided mode [review]
Deps: T15. Cites §16.2, §5, §10, §13, §14.
- Add the setup mode choice, `hint_given`, the hint route, hint levels in `fold`, hints in `/speech` and the brain context, and the evaluator.md rule.
- Write the hints for the 3 P0 cards and add them to card lint.
- Add the scripted cases "hint escalation" and "no more hints", using the `hint` step ([TESTING §4](TESTING.md#4-scripted-session-format)).

Accept:
- Card lint fails a card that is missing a hint level and a card with a hint containing a proposal phrase, and passes all 3 P0 cards.
- Repeating a hint request with the same `eventId` appends nothing. Four requests in one phase return levels 1, 2 and 3, then `noMoreHintsLine`, and the next phase starts again at level 1.
- The hint route returns 409 for an interview-mode session, for a paused or ended session, and while a decision is in flight. It makes 0 model calls.
- The brain context shows hints as `<hint level="n">` inside `<transcript>`, and the cache-prefix test still passes.
- `/speech` accepts a `hint_given` event, and a hint restarts the gate's silence timer the way an interviewer turn does.
- e2e: the Hint control works by keyboard, and the debrief shows the hint count.

### T18 Drill mode [review]
Deps: T17. Cites §16.3, §6.4, §8.2, §14.
- Add drill setup (focus and duration), focus-phase timing from `drill` in policy.json, the drill opening, validation rule 4 for drills, and two-dimension evaluation.
- Add the scripted cases "sizing drill" and "drill transition rejected".

Accept:
- Under the fake clock, a 10-minute drill runs its focus phase for 9 minutes, then `wrap_up`, then ends on time.
- In a drill, a `transition` to any phase other than `wrap_up` is rejected.
- `POST /api/sessions` returns 400 for a drill without a `focus` or with a duration outside `drill.durations`, and for a `focus` outside a drill.
- In a drill, evaluator output must hold exactly the focus dimension and `communication`. Any other set is rejected and retried, and the debrief shows no overall score.
- Card lint checks every drill opening against every card with `check_utterance`.
- e2e: setup → 10-minute sizing drill → debrief with two scores.

### T19 Card library
Deps: T17. Cites §16.4, §10.
- Write the 9 new cards, with hints.

Accept:
- All 12 cards pass card lint, with every probe, hint and drill opening passing `check_utterance` at each of the card's levels.
- An integration test starts a session on each of the 12 cards, and every opening turn passes validation.
- The H3 line in PROGRESS.md lists the new cards for review.

### T20 Product release [review]
Deps: T16, T18, T19. Cites §14, §15, §16, P1 Definition of Done.
- Update the README's app section and `docs/RELEASE_REPORT.md` for P1. Re-run `npm audit`.
- Prepare gate H4 with `scripts/calibration.mjs`. `kit <sessionIds…>` writes each session's transcript and final diagram without the evaluator's output, plus a scoring sheet built from the rubric. `compare <scores.json>` reports, per dimension, the evaluator's difference from the median human score and the null/non-null agreement. Record H4 in Needs human.

Accept:
- Every P1 Definition of Done item is checked, with evidence.
- The P1 text flows pass on Firefox and WebKit.
- The release report lists the open TECH_DEBT items and the [SPEC §16.5](SPEC.md#165-held-for-a-trigger) options, each with its trigger.
- On mock sessions, the calibration kit contains no evaluator score or rationale, and `compare` on a fixture reports the expected differences.

The options in SPEC §16.5 are not tickets. They wait for their triggers.
