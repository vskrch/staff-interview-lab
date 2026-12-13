# Progress

Loop state. The agent updates this file at the end of every ticket ([AGENTS.md](AGENTS.md)). Humans answer Needs-human items in place. Ticket dependencies live in [docs/PLAN.md](docs/PLAN.md).

Status values: `todo`, `doing`, `done`, `blocked: <reason>`, `gate: H<n>`.

| Ticket | Status | Evidence |
|---|---|---|
| T1 Baseline import | done | `npm ci && npm run build && npm test` exit 0 (build 8.0s, 22 tests). `npm audit --omit=dev` has 16 advisories: the 1 critical is Next 15.4.10 (fixed only in 15.5.x, outside the SPEC pin); others are Excalidraw/mermaid transitives (lodash-es, nanoid, katex, postcss, sharp, zod). All listed in Decisions. |
| T2 Quality gate | todo | |
| T3 Credentials and local hardening | todo | |
| T4 Policy port | todo | |
| T5 Session ledger | todo | |
| T6 Content | todo | |
| T7a Brain adapter and context | todo | |
| T7b Turn loop and scripted sessions | todo | |
| T8 Text interview UI | todo | |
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
- H3 Card review: the 3 cards in `content/cards/` pass the mechanical §10 rules (T19 adds 9 more). An experienced interviewer should review them for realism and difficulty. Open, non-blocking.

## Decisions

- T1 baseline: the base landing page and its test are removed, not ported. It embedded a remote YouTube iframe and outbound GitHub links (SPEC §11), and SPEC §14 replaces `/` with setup. `@openai/agents` / `@openai/agents-realtime` and the base voice agent are removed at import instead of at T8 (TD-9): they were dead code in the new product and carried critical advisories. zustand stays pinned at 4.5.7. Jest uses `next/jest.js` for Node 26 ESM resolution.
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
