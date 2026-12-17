# Staff Interview Lab: tech debt register

The single home for known debt: inherited from the base, chosen deliberately by the [SPEC](SPEC.md), or found in the kit itself. Each item has a score, plus an owner ticket or a trigger. ADRs keep their own "revisit when" lines, and items here link to them.

**Priority = (Impact + Risk) × (6 − Effort)**, each scored 1–5. Effort: 1 is under an hour, 2 half a day, 3 one to two days, 4 about a week, 5 weeks or human work.

## Rules

- When the agent takes a deliberate shortcut, it adds a row here and marks the code `// debt: TD-<n>`. Every `TODO` or `FIXME` must cite a TD ID; verify checks this (PLAN T2).
- To close an item, set its status to `closed` and name the commit or ticket.
- The release report (T15) lists every open item with its trigger.

## Register

| ID | Category | Debt | I | R | E | Pri | Why it matters | Remediation | When | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| TD-1 | Documentation | T7 and T13 each bundled two independent external integrations with about 15 Accept items | 4 | 3 | 1 | 35 | Under the 3-attempt rule, one stuck integration blocked the whole ticket and everything after it | Split into T7a/T7b and T13a/T13b | Kit, 2026-12-12 | closed |
| TD-2 | Test | Inherited `route.test.ts` asserts the defects: a browser-supplied key and the `NEXT_PUBLIC_` fallback | 3 | 4 | 1 | 35 | The rule that tests change only with the SPEC would make the agent keep tests that defend a key leak | AGENTS.md exception for inherited tests; T3 deletes them with the route | Kit, 2026-12-12; T3 | closed in kit, executed at T3 |
| TD-3 | Documentation | Deliberate debt was scattered across DESIGN and the ADRs with no priority, and agent shortcuts had no place to go | 3 | 3 | 1 | 30 | Invisible debt resurfaces as surprise rework | This register, plus the AGENTS.md rule and the `TODO` check | Kit, 2026-12-12 | closed |
| TD-4 | Dependency | Model churn: a retired `DECISION`/`EVALUATOR`/`TRANSCRIBE`/`TTS_MODEL` fails with an opaque provider error. GPT-Live-1 was deprecated within months | 2 | 4 | 2 | 24 | The app stops working on a vendor's schedule | A model-not-found error names the env var to change. The capability matrix records model IDs, check dates and known shutdown dates | T7a, T13a, T15 | open |
| TD-5 | Architecture | Client energy VAD is crude in noise and may trigger on the interviewer's own audio | 3 | 3 | 2 | 24 | False turns or clipped speech ruin a voice session | Switch to `@ricky0123/vad-web` (pre-approved, SPEC §9). Push-to-talk is the fallback until then | Trigger: H1 reports false triggers | open |
| TD-6 | Code | SPEC §4 requires a reason on every lint suppression, but nothing enforces it; upstream has two without reasons | 2 | 2 | 1 | 20 | Suppressions pile up unexplained and hide real warnings | Verify fails on `eslint-disable` without a `-- reason`, and on any `TODO`/`FIXME` without a TD ID | T2 | open |
| TD-7 | Dependency | `content/pricing.json` is maintained by hand and drifts from real prices | 2 | 3 | 2 | 20 | Budget caps quietly overspend or end sessions early | Startup and Diagnostics warn when a price's date checked is over 90 days old | T12 | open |
| TD-8 | Infrastructure | Silent audio may be billed as transcription minutes | 2 | 2 | 2 | 16 | Up to about 40% of the biggest cost may be waste ([DESIGN §3](DESIGN.md#3-estimates)) | Gate the outgoing track on VAD, at the risk of clipping the first syllable | Trigger: the paid smoke after T13b shows billed minutes near session minutes | open |
| TD-9 | Dependency | `@openai/agents` and `@openai/agents-realtime` become dead once the base's voice agent is replaced | 1 | 2 | 1 | 15 | Bundle weight and supply-chain exposure for unused code | Delete the base's voice-agent modules and remove both packages | T8 | closed: packages removed at T1, base voice agent deleted at T8 |
| TD-10 | Dependency | The pinned minors lag their patches (Excalidraw 0.18.0 vs 0.18.1) | 1 | 2 | 1 | 15 | Known bugs and fixes left on the table | Take the latest patch of each pinned minor unless a test breaks | T1 | open |
| TD-11 | Code | Policy logic lives in two implementations: the Python oracle and the TypeScript port | 2 | 1 | 1 | 15 | Every policy change needs three edits: Python, TypeScript and vectors | Keep through P0, because two independent implementations catch mistakes in edited vectors. Retire the oracle if policy edits become frequent, and repoint SPEC §6 to the TypeScript functions | Trigger: more than 3 policy changes after P0 | open |
| TD-12 | Architecture | The decision call waits for the completed transcript | 3 | 2 | 3 | 15 | It is the largest remaining latency lever | Start a speculative brain call on transcript deltas at `speechStopped`, and drop it if the final text differs | Trigger: H1 p95 above 2.5 s ([DESIGN §3](DESIGN.md#3-estimates)). If p95 still misses afterwards, [ADR-0001](adr/0001-voice-pipeline.md) is revisited | open |
| TD-13 | Test | Phrase-list leak detection misses paraphrased leaks | 2 | 3 | 3 | 15 | Mock interviews could still coach the candidate | Add a judge limited to the rationale codes where leaks occur, or grow `leakPhrases` from the judge's findings ([ADR-0003](adr/0003-deterministic-policy.md)) | Trigger: benchmark semantic-leak target missed | open |
| TD-14 | Architecture | Voice is supported on Chromium only | 2 | 2 | 3 | 12 | A user on Safari or Firefox gets text only | Validate the WebRTC and VAD path on WebKit and Firefox | Trigger: user need | open |
| TD-15 | Architecture | Every diagram revision stores the full scene (1–2 MB per session) | 1 | 2 | 3 | 9 | Disk use and slower cold loads as history grows | Store keyframes plus diffs | Trigger: a ledger over 5 MB | open |
| TD-16 | Dependency | Next 15.4 is one major behind (16.5.1 on 2026-12-12) | 1 | 3 | 4 | 8 | Security support for 15.x will end | Upgrade after P0, with the full e2e suite as the safety net | Trigger: 15.x leaves security support or an advisory has no 15.x patch | open |
| TD-17 | Dependency | Zustand is pinned at 4.5.7 (5.1.0 current) | 1 | 1 | 2 | 8 | Small API drift, no current risk | Upgrade together with TD-16 | With TD-16 | open |
| TD-21 | Dependency | `@excalidraw/excalidraw` ships a public Firebase web config (client identifier, not a secret) in its bundle | 1 | 1 | 1 | 7 | The secret scanner must allowlist one literal; no runtime risk because collaboration is never enabled | Re-check on each Excalidraw upgrade and drop the allowlist if the config leaves the bundle | Trigger: Excalidraw upgrade | open |
| TD-18 | Test | The rubric is uncalibrated | 4 | 4 | 5 | 8* | Caps the product's credibility, so no score can be called accurate | Gate H4, then rubric v2 anchors, tracking evaluator drift per model and per prompt hash (sessions already record both) | After P0, through H4 | open |
| TD-19 | Architecture | JSONL storage has no queries across sessions | 1 | 1 | 3 | 6 | History search and analytics need a full scan | Move to SQLite behind the store interface ([ADR-0002](adr/0002-session-ledger.md)) | Trigger: search needed, or more than 1,000 sessions | open |
| TD-20 | Architecture | Not ready for multiple users: state, locks and leases live in one process; there is no auth, no push and no transcript encryption | 1 | 1 | 5 | 2 | Blocks any hosted version | Postgres ledger keyed on `session_id, sequence`; leases in the database or Redis; SSE push; auth; a platform key with per-user metering and quotas; encryption and retention; security review H5 | Trigger: decision to host | open |

| TD-22 | Accessibility | Excalidraw's own toolbar, zoom and footer controls have unlabeled buttons, a label/content mismatch and a top-level footer landmark | 4 | 2 | 3 | 18 | The whiteboard is a core surface, so screen-reader and keyboard users cannot fully operate it even though the app shell is clean | Keep the app shell under the stricter axe gate (moderate+); track upstream fixes; add a keyboard/text diagram fallback or patch the wrapper when the canvas becomes a release blocker | Trigger: Excalidraw upgrade, or a whiteboard accessibility requirement | open |
| TD-23 | Test | Paid bench fidelity: scripted `at`/`advance` timestamps replay over real HTTP without a fake clock, and the offline leak judge is a regex list rather than the SPEC §15 model judge | 3 | 3 | 3 | 18 | Paid benchmark results would not reproduce exact time-limit boundaries and could miss paraphrased leaks, so H2 conclusions stay narrower than the target metrics suggest | Inject a benchmark clock into the server or drive the engine with a fake clock, and add a budgeted model-judge call in live mode (the mock regex judge stays for offline runs) | Before relying on H2 benchmark numbers for a release | open |

\* TD-18 ranks low only because its effort needs humans. It still gates any claim of accuracy (SPEC §1), so H4 tracks it whatever its score.

## Phased plan

**Phase 0, in the kit (done 2026-12-12).** TD-1, TD-2 and TD-3 are closed. TD-4, TD-6, TD-7, TD-9 and TD-10 are now Accept items on their tickets, so they get paid down alongside feature work at no separate schedule cost.

**Phase 1, during P0** (carried by tickets; no separate work):

| Ticket | Pays down |
|---|---|
| T1 | TD-10 |
| T2 | TD-6 |
| T3 | TD-2 (deletes the inherited tests) |
| T8 | TD-9 |
| T7a, T13a, T15 | TD-4 |
| T12 | TD-7 |
| T13b paid smoke, H1 | Measure the triggers for TD-5, TD-8 and TD-12 |

**Phase 2, after P0** (trigger-driven): each remaining item waits for its trigger. The metric behind every trigger already has a source: H1 and the Diagnostics section (TD-5, TD-12), the paid smoke (TD-8), the benchmark (TD-13), `npm audit` and the Next.js support policy (TD-16), ledger sizes (TD-15), and H4 (TD-18). Review this register whenever one of those reports lands, and at every release.
