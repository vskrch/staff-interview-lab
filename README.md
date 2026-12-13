# Staff Interview Lab

A local, single-user mock interview app for system design. An AI interviewer talks with you by voice or text while you draw on a whiteboard, and every debrief score has to quote what you actually said. Nothing leaves your machine except calls to the model provider: there is no analytics or telemetry.

**Status:** built. P0 (T1–T15) and P1 (T16–T20) are complete; only the human
gates remain. All tests run on mocks, so the quick start needs no API key.

## Quick start (no key)

```sh
cp .env.example .env.local      # PROVIDER_MODE=mock by default
npm ci
npm run dev                     # http://127.0.0.1:3000
```

Open the page, pick one of 12 cards, and start. The header shows a **Mock provider**
badge: the interviewer, whiteboard observer and evaluator are deterministic
stubs, and nothing leaves the machine. Copy `.env.example`, set
`PROVIDER_MODE=live`, `OPENAI_API_KEY`, `DECISION_MODEL` and `EVALUATOR_MODEL`
for real providers.

```sh
npm run verify                  # typecheck, lint, format, tests, oracle, build, scanners, e2e
npm test                        # Jest only
npm run e2e                     # Playwright on mocks (Chromium, plus text flows on Firefox and WebKit)
npm run calibration -- kit <sessionId>…   # H4 blind kit in calibration/: transcript, diagram, scoring sheet
npm run calibration -- compare <scores.json>  # H4 evaluator-vs-median report
npm run bench                   # scripted cases on the configured providers; live runs need PAID_TESTS_BUDGET_USD
npm run smoke:voice             # paid 2-minute live voice smoke; refuses when PAID_TESTS_BUDGET_USD=0
npm run release:capabilities    # regenerate the matrix in docs/RELEASE_REPORT.md
```

## P1 features

- **Replay:** every debrief evidence item opens `/sessions/<id>/replay` at the
  event it cites, with the transcript and whiteboard of that moment. Replay is
  GET-only and works by keyboard.
- **Guided mode:** a Hint control returns three levels of questions per phase,
  then a no-more-hints line. Hints make no model call, are spoken like an
  interviewer turn, and the debrief counts them.
- **Drill mode:** a 10- or 15-minute session on one rubric focus (sizing, API and
  data, reliability or trade-offs). It starts in the focus phase, reserves the
  last minute for wrap-up, and the debrief scores only that focus and
  communication.
- **12 cards:** three P0 scenarios plus nine more, each with hidden constraints,
  probes, hints and leak phrases.

## Configuration

All configuration is server-side environment, documented in
[`.env.example`](.env.example): `PROVIDER_MODE` (`mock` or `live`), the optional
`OPENAI_API_KEY` (required in live mode), `DECISION_MODEL`, `EVALUATOR_MODEL`,
`TRANSCRIBE_MODEL`, `TTS_MODEL`, `SESSION_BUDGET_USD`, `DAILY_BUDGET_USD` and
`PAID_TESTS_BUDGET_USD`. An invalid value stops startup and names the variable;
a missing live key names both fixes. Secrets belong in `.env.local` only, never
in a `NEXT_PUBLIC_` variable.

## Privacy and limits

- Local and single-user: the server binds `127.0.0.1`, sessions live as JSONL in
  `data/`, and Delete removes those files. No analytics, telemetry or remote
  assets; the only outbound calls are the configured provider origins, enforced
  by CSP, the egress guard and the bundle scanner.
- Voice runs on Chromium; Firefox and WebKit are text-only (TD-14). Audio is not
  recorded; transcripts and diagrams are stored until you delete the session.
- Scores are practice feedback from an uncalibrated rubric until gate H4. Voice
  latency, semantic-leak and cost targets need the human gates H1 and H2.

## Before you start

- Node 26, Python 3, git, and Chrome (Chrome only for the voice gate).
- No API key until gate H2: every test and every ticket runs on mock providers.

## Start the build loop

Open a coding-agent session at the repository root and give it one instruction:

```text
Follow AGENTS.md until it tells you to stop.
```

Claude Code loads AGENTS.md through [CLAUDE.md](CLAUDE.md); agents that read `AGENTS.md` directly need nothing more. Let the agent run `npm`, `npx`, `python3` and `git` in this folder, and reach the npm registry and official docs.

All loop state lives in [PROGRESS.md](PROGRESS.md) and git. If a session ends, start a new one with the same instruction, and it resumes the ticket marked `doing`.

## Watch it

- [PROGRESS.md](PROGRESS.md) shows each ticket's status and evidence, the agent's Decisions, what it needs from you, and paid spend.
- `git log --oneline main` shows commits named `T<N>: …`. Each ticket is built on its own branch, `t<N>-<slug>`.
- [docs/PLAN.md](docs/PLAN.md) has 22 tickets. P0 (T1–T15) built the core, and P1 (T16–T20) added replay, guided and drill modes, and the 12-card library. Each phase has a Definition of Done.

## Your part: the human gates

The agent prepares each gate and adds a line under **Needs human** in PROGRESS.md, then keeps working. Only you can close a gate. [PLAN § Human gates](docs/PLAN.md#human-gates) defines each one.

| Gate | When | What you do |
|---|---|---|
| H3 Card review | Any time; it doesn't block | Read the 12 cards in `content/cards/` and note anything unrealistic |
| H2 Paid runs | When PROGRESS asks, after T13b | In `.env.local`, set `OPENAI_API_KEY` and `PAID_TESTS_BUDGET_USD`. $10 is a reasonable first budget: one benchmark is about 15 short text sessions plus 9 evaluator runs, and [DESIGN §3](docs/DESIGN.md#3-estimates) puts a full 60-minute text session at $0.20–0.90. The scripts stop at the cap |
| H1 Real voice | After the paid voice smoke | Run one 10-minute and one 45-minute voice session in Chrome with a real mic. Paste the latency report from the debrief's Diagnostics section into PROGRESS, and note false triggers or clipped speech |
| H4 Calibration | After P1 | Run `npm run calibration -- kit <ids…>`, have at least 3 interviewers blind-score at least 5 sessions, then `npm run calibration -- compare <scores.json>` |
| H5 Security review | Before exposing the app beyond your machine | Outside P0 |

To close a gate, replace `Open.` on its line with `Passed YYYY-MM-DD by <name>: <one-line result>.`

`.env.local` is gitignored. Keep the key there and nowhere else.

## When the agent stops or asks

- **`blocked: <reason>` with a Needs-human line:** the work needs something only you can grant, such as money, code from an unlicensed source, a relaxed rule, or a contract change ([AGENTS.md § Decisions and escalation](AGENTS.md#decisions-and-escalation)). Decide, add your decision as a Decisions line, and set the ticket back to `todo`.
- **`blocked` after 3 failed attempts:** read the evidence in its row. Fix the SPEC or add a hint as a Decisions line, then set the ticket back to `todo`.
- **Changing what gets built:** edit [docs/SPEC.md](docs/SPEC.md) and [docs/PLAN.md](docs/PLAN.md), or `content/` for prompts, cards and policy settings, before the ticket that implements the change starts.

## Undo a ticket

Each ticket's commits sit between the previous ticket's branch and its own. Revert that range without rewriting history, then set the row back to `todo`. Revert any later tickets that build on it first.

```sh
git revert --no-edit t7a-brain..t7b-turn-loop   # undoes T7b; use your real branch names
```

## Costs

- Tests, CI and `npm run verify`: nothing, since they run on mocks.
- Paid scripts: capped by `PAID_TESTS_BUDGET_USD`, with spend recorded in PROGRESS.md.
- Using the app live: capped by `SESSION_BUDGET_USD` (default $3) and `DAILY_BUDGET_USD` (default $10). [DESIGN §3](docs/DESIGN.md#3-estimates) has the estimates.

## Reading order

[DESIGN](docs/DESIGN.md) explains why the system is shaped this way, and the [ADRs](docs/adr/) record the three main decisions. [SPEC](docs/SPEC.md) holds the contracts, [PLAN](docs/PLAN.md) the tickets and gates, [TESTING](docs/TESTING.md) how everything is proven, and [TECH_DEBT](docs/TECH_DEBT.md) the known debt.
