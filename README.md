# Staff Interview Lab

**A voice-first system design interview room that runs on your laptop.** An AI interviewer listens, pushes back, watches you draw, and writes a debrief where every score has to cite what you actually said or drew.

Local-first · voice or text · live whiteboard · evidence-backed debrief · no telemetry

![The interview room](docs/images/interview.png)

## What it is

Most mock-interview tools give you a prompt and a text box. This one tries to reproduce the room: a clock, a whiteboard, an interviewer who waits for you to finish a thought, interrupts when you hand-wave, and follows the graph you are drawing.

- **A real conversation.** Live transcription through an ephemeral token, energy VAD for turn boundaries, streaming PCM speech back, barge-in when you start talking over the interviewer.
- **A shared whiteboard.** Excalidraw runs locally with its fonts copied into `public/`; the app reads nodes and bound arrows into a debounced diagram revision.
- **A debrief with receipts.** Seven rubric dimensions, each score tied to a transcript quote or a diagram label. Fabricated, echoed or interviewer-owned evidence is dropped.
- **Modes that change the pressure.** A full interview, guided hints that escalate in three levels, or a 10/15-minute drill on one focus.
- **Twelve scenarios.** Webhooks, feature flags, file sync, scheduling, logs, media, notifications, rate limits, autocomplete, seat reservation, usage metering and chat presence.

## The room

| Setup | Debrief |
| --- | --- |
| ![Call sheet](docs/images/setup.png) | ![Editorial debrief](docs/images/debrief.png) |

The setup is a call sheet: scenario, format, level, clock and channel, one decision per line. The interview is a studio stage: whiteboard on the left, interviewer and transcript on the right, spend and status in the header. The debrief is an editorial report: one overall number, dimension rows with evidence and a replay link, contradictions with repair status, the final diagram and diagnostics.

Guided and drill modes keep the same room but change the opening, the phase budget and the debrief:

| Guided | Drill |
| --- | --- |
| ![Guided hints](docs/images/guided.png) | ![Sizing drill](docs/images/drill.png) |

## Run it

Mock mode is the default. It needs no key and makes no network calls.

```sh
git clone https://github.com/vskrch/staff-interview-lab.git
cd staff-interview-lab
cp .env.example .env.local
npm ci
npm run dev
```

Open <http://127.0.0.1:3000>, pick a card, and start. The header shows **Mock provider**: the interviewer, evaluator and voice are deterministic stubs, so the whole flow — including push-to-talk — works offline.

### Live providers

```sh
cp .env.example .env.local
```

Set these in `.env.local`:

| Variable | Purpose |
| --- | --- |
| `PROVIDER_MODE` | `mock` (default) or `live` |
| `OPENAI_API_KEY` | Server-only key; never expose it as `NEXT_PUBLIC_*` |
| `DECISION_MODEL` | Interviewer brain model |
| `EVALUATOR_MODEL` | Debrief model |
| `TRANSCRIBE_MODEL` | Live transcription model |
| `TTS_MODEL` | Interviewer voice model |
| `SESSION_BUDGET_USD` | Per-session cap; the evaluator reserve is held back |
| `DAILY_BUDGET_USD` | Daily cap across sessions, reset at local midnight |
| `PAID_TESTS_BUDGET_USD` | Enables paid smoke and benchmark scripts; `0` refuses them |

An invalid value stops startup and names the variable. Spend is estimated from `content/pricing.json` and written into the ledger; prices older than 90 days raise a warning.

## Voice and live mode

Voice is the default channel when the provider can support it. In live mode the browser asks the server for a short-lived transcription token, opens a WebRTC session, and never sees the long-lived key. A client-side energy VAD measures the noise floor, learns a threshold, and commits a turn after the configured hangover. The microphone is requested with echo cancellation and noise suppression; headphones are recommended so the interviewer's own voice does not become your turn.

The interviewer's speech streams back as PCM and is scheduled back to back. Starting to speak stops playback immediately and records an `interrupted` provider event, the same way a human interviewer would yield. If ears fail three times the app keeps the session and moves you to text; if TTS fails three times the mouth disables and the room continues silently.

Live voice is Chromium-only for now (`TD-14`). Firefox and WebKit run the text flows.

## Evidence, not vibes

The evaluator cannot award a score without evidence:

- Each dimension carries 0–4 or `null`, a short rationale and a drill.
- Every evidence item must resolve to a real event. Fabricated quotes, quotes from the interviewer, echoes of the interviewer's own words, unknown events and missing diagram labels are dropped.
- A score whose evidence is all rejected becomes `null` with `evidence_rejected`.
- A wrong or incomplete dimension set is rejected and retried at most once.
- A sparse session withholds the overall score and says so: *Not enough evidence for an overall score.*
- Contradictions are paired with their repair, and the debrief shows both.

The rubric is intentionally **uncalibrated** until human gate H4: the debrief says *Practice feedback from an uncalibrated rubric. Not a hiring prediction.*

## Verify

```sh
npm run verify
```

The last run on this tree: **green in 97.4 s**.

- Typecheck, ESLint and Prettier check.
- Jest: **643 tests, 45 suites, 29 snapshots**.
- Python policy oracle: 5 tests.
- 12 content cards lint clean.
- Next production build under an egress guard: no outbound connections.
- Client-bundle secret scan: clean.
- Annotation check: clean.
- Playwright: **23 tests** — 19 Chromium flows on mocks, plus the text and P1 flows on Firefox and WebKit.
- E2E server: no outbound connections.

Useful subsets:

```sh
npm test                         # Jest
npm run e2e                      # Playwright
npm run docs:screenshots         # regenerate the images in docs/images
npm run bench                    # scripted cases; live runs need PAID_TESTS_BUDGET_USD
npm run smoke:voice              # paid 2-minute voice smoke; refuses at budget 0
npm run calibration -- kit <sessionId>...
npm run release:capabilities     # regenerate the capability matrix
```

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>React + Excalidraw] -->|JSON events| A[Next.js route handlers]
  A --> L[(data/*.jsonl<br/>append-only ledger)]
  A --> P[Provider adapters]
  P -->|mock| M[Deterministic stubs]
  P -->|live| O[OpenAI text, transcription, TTS]
  L --> F[fold]
  F --> S[Session state]
  F --> D[Debrief + replay]
  V[Voice token] -->|ephemeral| B
  A -->|PCM| B
```

- `lib/interview/` is the pure core: policy gates, the reducer (`fold`), graph extraction, evidence validation, budgets, hints and drills.
- `lib/providers/` holds one interface with mock, text, speech and voice adapters. Tests never call a real provider.
- `app/api/sessions/[id]/*` owns the ledger contract, leases, recovery, export and assessment.
- `data/` is JSONL, one file per session, local only. Delete removes the files.

The binding contracts are in [`docs/SPEC.md`](docs/SPEC.md); the ticket history and evidence are in [`PROGRESS.md`](PROGRESS.md).

## Privacy and limits

- The server binds `127.0.0.1`. Sessions live in `data/` and are never uploaded.
- No analytics, telemetry, remote fonts or remote assets. CSP, the build-time egress guard, the Playwright egress guard and the bundle scanner enforce it.
- Audio is not stored. Transcripts, diagram revisions and metadata are, until you delete the session.
- The only outbound calls in live mode are to the configured provider origins.
- Single-user by design. There is no auth, multi-tenancy or hosted database.
- The rubric awaits human calibration; voice latency, semantic-leak and cost targets await the voice and paid-run gates.

See [`docs/RELEASE_REPORT.md`](docs/RELEASE_REPORT.md) for the capability matrix, [`docs/TECH_DEBT.md`](docs/TECH_DEBT.md) for every deliberate shortcut and [`docs/TESTING.md`](docs/TESTING.md) for the test layers.

## Repository map

```text
app/                 setup, interview, debrief, replay, history, API routes
components/ui/       the small design system
content/             cards, rubric, policy, prompts, pricing and voice knobs
lib/interview/       pure policy, fold, graph, evidence, budget and drill logic
lib/providers/       mock and OpenAI adapters
lib/client/          Ears, Mouth, mic monitor and the typed API client
tests/sessions/      28 scripted sessions
e2e/                 Playwright flows and axe checks
scripts/             verify, egress, secret scan, benchmark, calibration, screenshots
docs/                SPEC, PLAN, DESIGN, ADRs, reference oracle, release report
```

## Status

P0 (T1–T15) and P1 (T16–T20) are built. The remaining human gates are **H1** (real-mic voice sessions), **H2** (paid smoke and benchmark), **H3** (card review) and **H4** (rubric calibration); **H5** is the security review before anything leaves loopback. Nothing in the app is marked calibrated or production-hosted before those gates.
