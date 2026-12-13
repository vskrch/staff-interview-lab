# Release report

Staff Interview Lab, P0 release. Generated evidence lives beside each item; the
capability matrix below is written by `npm run release:capabilities` from
[`lib/providers/capabilities.ts`](../lib/providers/capabilities.ts).

## Definition of Done (P0)

| Item | Status | Evidence |
|---|---|---|
| 1. Fresh clone `npm ci && npm run verify` is green; the quick start serves on 127.0.0.1:3000 | Verified | `/tmp/lab-fresh` clone: `npm ci` and `npm run verify` exit 0 in 76.2 s; `npm run dev` shows the Mock provider badge with no key and no page errors |
| 2. T1–T15 done or waiting only on a human gate | Verified | PROGRESS.md rows; H1/H2/H5 open, H3 non-blocking, H4 after P0 |
| 3. Playwright on mocks: setup → text interview with whiteboard → end → debrief → export → delete | Verified | `the P0 journey` e2e, 1 test |
| 4. A 60-minute fake-clock session ends on time; replaying its ledger reproduces equal state | Verified | `store`/`fold` tests: 20-seed reload equivalence and the 30/45/60 wrap-up cases |
| 5. All 15+ scripted cases pass on mocks | Verified | `npx jest tests/sessions --ci`: 15 passed, 16 snapshots |
| 6. Client-bundle secret scan clean; security tests green | Verified | verify's bundle scan and `lib/__tests__/middleware.test.ts` |
| 7. This report marks every Accept item verified or pending with its gate | Verified | This file and PROGRESS.md |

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

- `npm run verify`: green in 74.5 s on the main tree and 76.2 s on a fresh clone (T15; limit 10 minutes).
- Jest: 533 tests, 37 suites, 16 snapshots.
- Playwright: 10 tests: 8 Chromium (mocks) plus the text flow on Firefox and WebKit.
- Coverage: all files 95.24% lines / 87.08% branches; `lib/interview` 96.27/90.19 (threshold 95/90); `lib/providers` 91.69/72.41.
- Scripted cases: 15, all passing.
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
| TD-9 | `@openai/agents` packages | Removed at T1; closed at T8 |
| TD-10 | Pinned minor patches | Taken where tests allow; Excalidraw 0.18.1 |
| TD-11 | Python oracle duplication | More than 3 policy changes after P0 |
| TD-12 | Decision waits for final transcript | H1 p95 above 2.5 s |
| TD-13 | Phrase-list leak detection | Benchmark semantic-leak target missed |
| TD-14 | Voice only on Chromium | User need |
| TD-15 | Full scene per revision | A ledger over 5 MB |
| TD-16 | Next 15.4 one major behind | 15.x out of support or unpatched advisory |
| TD-17 | Zustand 4.5.7 | With TD-16 |
| TD-18 | Uncalibrated rubric | Gate H4 |
| TD-19 | JSONL has no cross-session queries | Search needed or 1,000 sessions |
| TD-20 | Not multi-user | Decision to host |
| TD-21 | Excalidraw Firebase public key | Excalidraw upgrade |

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
