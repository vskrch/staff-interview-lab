# Progress

Loop state. The agent updates this file at the end of every ticket ([AGENTS.md](AGENTS.md)). Humans answer Needs-human items in place. Ticket dependencies live in [docs/PLAN.md](docs/PLAN.md).

Status values: `todo`, `doing`, `done`, `blocked: <reason>`, `gate: H<n>`.

| Ticket | Status | Evidence |
|---|---|---|
| T1 Baseline import | done | `npm ci && npm run build && npm test` exit 0 (build 8.0s, 22 tests). `docs/REUSE_MAP.md` covers all 29 upstream files under `app/`, `components/`, `lib/` and `utils/`. `npm audit --omit=dev` has 16 advisories: the 1 critical is Next 15.4.10 (fixed only in 15.5.x, outside the SPEC pin); others are Excalidraw/mermaid transitives (lodash-es, nanoid, katex, postcss, sharp, zod). All listed in Decisions. |
| T2 Quality gate | done | `npm run verify` green in 23.4 s: typecheck, eslint `--max-warnings 0`, prettier, Jest + coverage (96.55% lines / 90.36% branches on `lib/interview`), Python oracle, `lint-cards` (3 cards clean), `next build` under the egress guard (0 connections logged), bundle scan clean, annotations clean. Guard fixtures: 10 tests in `scripts/__tests__/quality-gates.test.ts` (fake `sk-proj` fails, clean passes, `mask-no-clip`/`PAGE_SEGMENT_KEY` pass, `process.env.OPENAI_API_KEY` fails, React import under `lib/` fails lint, egress fetch to example.com fails and logs, bare TODO/reasonless disable fail). |
| T3 Credentials and local hardening | done | `npx jest lib/__tests__/env.test.ts lib/__tests__/middleware.test.ts lib/__tests__/logger.test.ts --ci` 42 passed (11 env, 19 middleware, 12 logger). Host `evil.example:3000` 403; `localhost`/`127.0.0.1` pass; foreign or missing Origin on `/api` mutations 403; mock mode starts with no key; live missing key names both fixes; logger redacts nested keys; package.json dev/start bind `127.0.0.1` (asserted). `git grep NEXT_PUBLIC_OPENAI` finds only docs and one test assertion; no source use. |
| T4 Policy port | done | `npx jest lib/interview/__tests__/policy.test.ts --ci` 52 passed: every vector in `docs/reference/cases.json` (gate, utterance, quote, aggregate) plus `normalize`/`contains` and NaN rejection. Verify also runs `python3 docs/reference/test_policy.py` (5 tests). |
| T5 Session ledger | done | `npx jest lib/interview/__tests__/events.test.ts lib/interview/__tests__/fold.test.ts lib/interview/__tests__/store.test.ts lib/api --ci` 79 passed (8 events, 30 fold, 22 store, 18 routes). Covers duplicate `eventId`, stale `expectedVersion` 409, candidate after `ended`, paused time excluded, restart listing/reading, 50 concurrent appends gapless 1..51, truncated final line dropped + logged, corrupt middle line names line 2, lease 409 then takeover, recovery pause at last contact, cold-load append does not re-read (spy), v0 upcast with bytes unchanged, server-only/client-only rejections, non-UUID 400 before filesystem access, 20-seed reload equivalence, and the route contract (201/204/400/404/409). |
| T6 Content | done | `npx jest lib/interview/__tests__/content.test.ts --ci` 18 passed: real content loads, id/file-name match, refs carry version+hash, edited copy changes only its hash, corrupted fixtures name the file and field (invalid JSON, wrong id, duplicate phase, missing prompt), `publicCard` key set exactly `id/title/prompt/levels`, level filtering, hints, number sources, 30/45 budget scaling, strict zod rejects extras. `node scripts/lint-cards.mjs` -> `lint-cards: 3 cards clean`; verify runs it. Route test asserts no hidden card field in a client-facing response; `../policy` cardId 400. |
| T7a Brain adapter and context | done | `npx jest lib/providers lib/interview/__tests__/context.test.ts --ci` 31 passed (17 text, 14 context). Contract test asserts the Responses request uses `text.format` with `strict: true`, parses a docs-shaped response and usage, prices it from `content/pricing.json`; timeout; `model_not_found` names `DECISION_MODEL`/`EVALUATOR_MODEL`; mock script exhausted. Context tests: section order, cache prefix through `</transcript>`, no candidate text in `system`, deterministic. |
| T7b Turn loop and scripted sessions | doing | `npx jest lib/interview/__tests__/engine.test.ts lib/interview/__tests__/validate.test.ts lib/interview/__tests__/turn.test.ts --ci` 46 passed. Covers the 60-minute fake-clock end (wrap-up at 42 min, closing line then `ended{time}`, no brain call after time, reload equality), end grace, budget end, 2 rejections after a bad retry, corrected retry, provider error, 1 brain call for 2 concurrent turns, stale discard, diagram revision not stale, transition ordering, ledger ops, validator rules 1-5, 30-minute scaling. Missing: `tests/sessions/*.json` runner and the 15 scripted cases. |
| T8 Text interview UI | done | `npm run verify` green in 31.6 s, including `npx playwright test`: 2 passed. e2e on `PROVIDER_MODE=mock`: setup -> start -> opening utterance -> 3 candidate turns -> interviewer reply -> pause/resume -> End -> `/sessions/[id]` debrief with the transcript; the Mock provider badge is visible; a second tab gets the open-elsewhere message; axe reports no serious or critical issues on setup, interview and debrief. Browser egress guard aborts any non-`127.0.0.1` request (asserted empty twice). CSP with a per-request nonce (`script-src 'self' 'nonce-...'`, `font-src 'self'`, `connect-src 'self' https://api.openai.com`) and `x-frame-options: DENY` are set in middleware. `/summary`, `/session-end` and their tests are deleted; `/interview` is `/interview/[id]`. Playwright is single-worker, zero-retry (a pass on rerun is a failure). |
| T9 Whiteboard observation | todo | |
| T10 Evaluator and debrief | todo | |
| T11 History, export, delete | todo | |
| T12 Budget | todo | |
| T13a Ears | todo | |
| T13b Mouth | todo | |
| T14 Benchmark runner | todo | |
| T15 Release | todo | |
| T16 Session replay | todo | |
| T17 Guided mode | todo | |
| T18 Drill mode | todo | |
| T19 Card library | todo | |
| T20 Product release | todo | |

## Needs human

- H2 Paid runs: set `OPENAI_API_KEY` and `PAID_TESTS_BUDGET_USD` in `.env.local` when you are ready to fund the paid voice smoke after T13b and the T14 benchmark. Open.
- H6 TTS shutdown: `gpt-4o-mini-tts` (SPEC §12 default) shuts down 2027-01-06. The replacement is Realtime TTS, which changes the §9 server-proxied PCM path. A human must decide whether to accept that change before the shutdown; T13b re-checks the docs at build time. Open, not blocking P0.
- H3 Card review: the 3 cards in `content/cards/` pass the mechanical §10 rules (T19 adds 9 more). An experienced interviewer should review them for realism and difficulty. Open, non-blocking.

## Decisions

- T1 baseline: the base landing page and its test are removed, not ported. It embedded a remote YouTube iframe and outbound GitHub links (SPEC §11), and SPEC §14 replaces `/` with setup. `@openai/agents` / `@openai/agents-realtime` and the base voice agent are removed at import instead of at T8 (TD-9): they were dead code in the new product and carried critical advisories. zustand stays pinned at 4.5.7. Jest uses `next/jest.js` for Node 26 ESM resolution.
- T2 scanners: `PAGE_SEGMENT_KEY` and `mask-no-clip` were false positives of the first secret regexes, so the scanner now anchors key tokens at a word boundary and only flags env-style reads (`process.env.X_KEY`), with regression tests. `check-annotations` skips its own source and its fixture test, which intentionally contain the forbidden patterns.
- T7a models: `DECISION_MODEL=gpt-6.1-terra` (fast responses, structured outputs, $1/$5 per 1M) and `EVALUATOR_MODEL=gpt-6.2-sol` (stronger reasoning, $2/$10 per 1M), both checked 2026-12-12 on developers.openai.com. At the §8.1 input sizes the evaluator call is about $0.19 worst case, so `content/pricing.json` reserves $0.25 per session.
- Fold semantics (2026-12-13): active time accrues from `session_started`, so the interval before the first candidate turn counts, and every appended event closes the previous interval. A dead lane's draft tests encoded "start at first activity"; they were corrected to SPEC §5, not the code.
- T1 audit: 16 production advisories remain. Critical: Next 15.4.10 has no 15.4.x patch for the 2026 RSC/image-optimizer advisories; 15.5.29 fixes them, but SPEC §4 pins 15.4.x. Deferred to TD-16 as a Needs-human decision. High/moderate: Excalidraw's mermaid/katex/nanoid/lodash-es chain, plus postcss, sharp and zod patch levels; none ship server-side input paths that this app calls. Re-checked at T15.

Final as of 2026-12-12. Changing any of these means escalating (AGENTS.md).

- Kit review: the reference oracle passes `python3 docs/reference/test_policy.py` (5 tests covering 47 vectors). The originals are archived in `.kit-backup/original-kit-2026-12-12.tar.gz`.
- ADRs accepted: [0001 voice pipeline](docs/adr/0001-voice-pipeline.md), [0002 session ledger](docs/adr/0002-session-ledger.md), [0003 deterministic policy](docs/adr/0003-deterministic-policy.md). Changing any of them means escalating. ADR-0001 action item 4 re-checks GPT-Live-1.1 after H1.
- The latency target is p95 ≤ 2.5 s, not 2 s, because the decision call adds a hop (SPEC §15).
- SystemDesign.ai is reference only. Its canvas diff tracks style and position, not graph structure, and it targets React 18 and Electron (SPEC §2).
- All 3 P0 cards are written and pass the card rules: `webhook-delivery`, `config-rollout`, `usage-metering`.
- Excalidraw 0.18.0 exports `getSceneVersion`, checked in the npm package; SPEC §7 uses it as `clientSeq`.
- Design pass (docs/DESIGN.md): `SESSION_BUDGET_USD` defaults to 3, because a 60-minute voice session can cost up to about $2.40 (`gpt-live-transcribe` checked at $0.017/min). The brain context order is stable → append-only → volatile, so prompts cache. Added rules for recovery pauses, truncated log lines, the single-tab lease, and failures of the brain, TTS and evaluator.
- Tech-debt pass ([docs/TECH_DEBT.md](docs/TECH_DEBT.md)): 20 items scored. T7 and T13 are split into T7a/T7b and T13a/T13b so one stuck integration can't block the other. TD-4, TD-6, TD-7, TD-9 and TD-10 are Accept items on T1, T2, T7a, T12, T13a, T13b and T15. AGENTS.md lets inherited upstream tests that assert removed behavior be deleted with that code.
- Docs and plan-coverage pass: [README.md](README.md) is the operator guide. The loop now resumes a `doing` ticket and treats `gate: H<n>` dependencies as met. PLAN gained the whole-journey e2e (T11, Definition of Done item 3) and `npm run smoke:voice` with its zero-budget refusal (T13b). SPEC §12: `PROVIDER_MODE` defaults to `live`, and the key is required only in live mode.
- Complete plan: P1 is now 5 full tickets (T16 replay, T17 guided, T18 drill, T19 12 cards, T20 release) with its own Definition of Done and contracts in SPEC §16. Gemini, whiteboard images, LiveKit/Pipecat and audio recording are held for triggers (SPEC §16.5), since none is needed for practice. Session `mode` `mock` is renamed `interview`, to avoid confusion with `PROVIDER_MODE=mock`. The P1 policy lines (`noMoreHintsLine`, drill openings) pass `check_utterance` against all 3 cards.
- No telemetry (SPEC §11): the base sends Vercel analytics and speed insights, builds with Google Fonts, and Excalidraw 0.18 fetches fonts from esm.sh unless `EXCALIDRAW_ASSET_PATH` is set (checked in the 0.18.1 package). T1, T2, T8, T9 and T15 remove each one and add egress checks. TD-9 moves to T8, where the base's voice agent becomes dead code.
- Coverage audit: 77 SPEC requirements traced to tickets. Added the missing Accept items: client `ended`/`paused` can't carry server-only reasons (T5); privacy line, unavailable banner and second-tab message (T8); contradictions and read-only diagram (T10); daily budget on setup (T12); provider-mode key rule (T3); mic constraints, voice availability and keywords (T13a); capability matrix source and verify under 10 minutes (T15); hint speech and timing (T17); drill session validation (T18); and the H4 calibration kit (T20). Removed `ended{reason: error}`, which nothing triggered.

## Paid spend

$0.00 of `PAID_TESTS_BUDGET_USD`.
