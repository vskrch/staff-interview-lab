# Release report

Staff Interview Lab, P0 and P1 release. Generated evidence lives beside each
item; the capability matrix below is written by `npm run release:capabilities`
from [`lib/providers/capabilities.ts`](../lib/providers/capabilities.ts).

## Definition of Done (P0)

| Item | Status | Evidence |
|---|---|---|
| 1. Fresh clone `npm ci && npm run verify` is green; the quick start serves on 127.0.0.1:3000 | Verified | `/tmp/lab-fresh` clone: `cp .env.example .env.local`, `npm ci` and `npm run verify` exit 0 in 76.2 s; `npm run dev` shows the Mock provider badge with no key and no page errors |
| 2. T1–T15 done or waiting only on a human gate | Verified | PROGRESS.md rows; H1/H2/H5 open, H3 non-blocking, H4 after P0 |
| 3. Playwright on mocks: setup → text interview with whiteboard → end → debrief → export → delete | Verified | `the P0 journey` e2e, 1 test |
| 4. A 60-minute fake-clock session ends on time; replaying its ledger reproduces equal state | Verified | `store`/`fold` tests: 20-seed reload equivalence and the 30/45/60 wrap-up cases |
| 5. All 15+ scripted cases pass on mocks | Verified | `npx jest tests/sessions --ci`: 28 passed, 28 snapshots |
| 6. Client-bundle secret scan clean; security tests green | Verified | verify's bundle scan and `lib/__tests__/middleware.test.ts` |
| 7. This report marks every Accept item verified or pending with its gate | Verified | This file and PROGRESS.md |

## Definition of Done (P1)

| Item | Status | Evidence |
|---|---|---|
| 1. The P0 Definition of Done still holds | Verified | `npm run verify` is green with every P0 e2e; no validator, budget, security or evidence rule was relaxed in T16–T20 |
| 2. T16–T20 done, or waiting only on a human gate | Verified | PROGRESS.md: T16–T20 done. H1/H2/H5 open, H3 non-blocking, H4 kit ready |
| 3. Playwright on mocks covers guided (4 hints), a 10-minute sizing drill and replay from an evidence link | Verified | `guided hints escalate…`, `a 10-minute sizing drill…` and `the P0 journey` (replay) e2e in Chromium |
| 4. All 12 cards pass the card and hint rules | Verified | `node scripts/lint-cards.mjs` -> `lint-cards: 12 cards clean`; the route test starts every card |
| 5. At least 19 scripted cases pass on mocks | Verified | `npx jest tests/sessions --ci`: 28 passed, 28 snapshots |
| 6. This report and the README cover the P1 features | Verified | This section, the P1 table above and the README's P1 features |

## Capability matrix

<!-- capabilities:begin -->
| Implementation | Role | Mode | Flow | Models (env or ID) | Network | Notes |
|---|---|---|---|---|---|---|
| openai-text | brain | live | text → text | DECISION_MODEL, EVALUATOR_MODEL | yes | Structured JSON via the Responses API; a missing model names its env var (TD-4). |
| heuristic | brain | mock | text → text | — | no | Deterministic mock brain; honest about uncertainty; supports [fail-brain]. |
| mock-evaluator | brain | mock | text → text | — | no | Deterministic rubric scores for tests; supports [fail-assessor]. |
| openai-transcription | ears | live | audio → text | TRANSCRIBE_MODEL | yes | Ephemeral client secret; WebRTC; client energy VAD (TD-5, TD-14). |
| mock-ears | ears | mock | audio → text | — | no | Push-to-talk returns a fixed phrase; one turn per hold. |
| openai-tts | mouth | live | text → audio | TTS_MODEL (gpt-4o-mini-tts default; shuts down 2027-01-06) | yes | Server-proxied PCM, streamed; no long-lived key in the browser. |
| mock-speech | mouth | mock | text → audio | — | no | Deterministic 440 Hz PCM sized from the utterance; nothing stored. |
<!-- capabilities:end -->

## Verification

- `npm run verify`: green in 97.4 s on the main tree (limit 10 minutes); the
  P0 fresh-clone run was green in 76.2 s.
- Jest: 643 tests, 45 suites, 29 snapshots.
- Playwright: 23 tests: 19 Chromium (mocks), 2 Firefox and 2 WebKit,
  covering the P0 text flow, the keyboard-only flow, the next-practice
  recommendation, replay whiteboard redraw, server-ended redirect, the canary
  audit and the P1 guided/replay/drill text flow.
- Coverage thresholds hold: `lib/interview` 95% lines / 90% branches.
- Scripted cases: 28, all passing.
- Python oracle: 5 tests.

## Security headers

CSP with a per-request nonce: `script-src 'self' 'nonce-…' 'strict-dynamic'`,
`style-src 'self' 'unsafe-inline'`, `img-src 'self' data: blob:`,
`font-src 'self'`, `connect-src 'self' https://api.openai.com`,
`worker-src 'self' blob:`, `frame-ancestors 'none'`; plus
`x-frame-options: DENY`, `referrer-policy` and `x-content-type-options`.
A test asserts the directive set.

## Dependency advisories

`npm audit --omit=dev` reports 16 advisories (1 critical, 12 high, 1 moderate,
2 low) at release: the critical is Next 15.4.10, whose 2026 RSC advisories have
no 15.4.x patch (TD-16, outside the SPEC §4 pin); the rest are Excalidraw's
mermaid/katex/lodash-es chain plus `sharp`/`postcss`/`zod` patch levels. None
ships a server-side input path this app calls; re-check at every release.

## Open technical debt

Every open item from [TECH_DEBT.md](TECH_DEBT.md) with its trigger:

| ID | Item | Trigger / owner |
|---|---|---|
| TD-4 | Model churn | Names the env var; re-check matrix dates each release |
| TD-5 | Client energy VAD | H1 reports false triggers |
| TD-6 | Suppression reasons | Enforced every verify run |
| TD-7 | Hand-maintained prices | 90-day stale warning |
| TD-8 | Silent transcription billing | Paid smoke reports billed minutes |
| TD-10 | Pinned minor patches | Taken where tests allow; Excalidraw 0.18.1 |
| TD-11 | Python oracle duplication | More than 3 policy changes after P0 |
| TD-12 | Decision waits for final transcript | H1 p95 above 2.5 s |
| TD-13 | Phrase-list leak detection | Benchmark semantic-leak target missed |
| TD-14 | Voice only on Chromium | User need |
| TD-15 | Full scene per revision | A ledger over 5 MB |
| TD-16 | Next 15.4 one major behind | 15.x out of support or unpatched advisory |
| TD-17 | Zustand 4.5.7 | With TD-16 |
| TD-18 | Uncalibrated rubric | After P1, through gate H4 |
| TD-19 | JSONL has no cross-session queries | Search needed or 1,000 sessions |
| TD-20 | Not multi-user | Decision to host |
| TD-21 | Excalidraw Firebase public key | Excalidraw upgrade |
| TD-22 | Excalidraw's unlabeled controls | Excalidraw upgrade or whiteboard accessibility requirement |
| TD-23 | Paid bench fidelity (clock and live judge) | Before relying on H2 benchmark numbers |

## Held for a trigger (SPEC §16.5)

Not built; each waits for its trigger and a human's approval.

| Option | Trigger |
|---|---|
| Gemini Live ears, or a Gemini text model | An OpenAI role has no supported model, or H1 fails on OpenAI ears |
| Whiteboard images for image-capable models | H1 or H3 finds the graph misses layout or annotations that matter |
| LiveKit or Pipecat | Direct WebRTC fails voice acceptance after documented attempts |
| Raw audio recording | A human asks for it (opt-in, local, deleted with the session) |

## Models and dates

| Env | Default | Checked | Shutdown |
|---|---|---|---|
| `DECISION_MODEL` | gpt-6.1-terra | 2026-12-12 | none known |
| `EVALUATOR_MODEL` | gpt-6.2-sol | 2026-12-12 | none known |
| `TRANSCRIBE_MODEL` | gpt-live-transcribe | 2026-12-12 | none known |
| `TTS_MODEL` | gpt-4o-mini-tts | 2026-12-12 | 2027-01-06 (H6) |

## Known limits

- Voice runs on Chromium only (TD-14); transcription is billed per minute even
  while silent (TD-8); the rubric is uncalibrated until H4; paid benchmarks and
  the real-voice gate need H2 and H1.
- Single user, local only: no auth, no remote access; loopback bind by default.
- No telemetry: the only outbound calls are the configured provider origins,
  enforced by CSP, the egress guard and the bundle scanner.
