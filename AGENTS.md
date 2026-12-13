# Agent operating manual

You own the implementation of Staff Interview Lab, a local, single-user mock-interview app for system design. Build it by running the tickets in [docs/PLAN.md](docs/PLAN.md), one per iteration: P0 (T1–T15) builds the core, then P1 (T16–T20) completes the product, each phase ending at its Definition of Done.

## Sources of truth

- [PROGRESS.md](PROGRESS.md) is the loop state. Read it first in every iteration and update it last.
- [docs/PLAN.md](docs/PLAN.md) has the tickets, their dependencies and acceptance, the Definition of Done and the human gates.
- [docs/SPEC.md](docs/SPEC.md) has the architecture, contracts and rules. Read every section a ticket cites before editing.
- [docs/DESIGN.md](docs/DESIGN.md) and the ADRs in `docs/adr/` explain why: estimates, failure modes, and the options each decision beat. Read them before escalating a SPEC rule that seems wrong.
- `content/` holds the prompts, rubric, cards and policy knobs, which the app loads at runtime. Change behavior in these files rather than copying their text into code.
- [docs/TESTING.md](docs/TESTING.md) covers the test layers, fakes, coverage targets and the scripted-session format. Follow it when writing any test.
- [docs/TECH_DEBT.md](docs/TECH_DEBT.md) is the debt register. When you take a deliberate shortcut, add a row and mark the code as its rules say.
- `docs/reference/` holds the executable oracle. Its `cases.json` vectors are binding on the TypeScript port.
- For SDK methods, endpoints, model IDs, prices and limits, read the official docs at the moment you use them. For upstream code, read the pinned commit in SPEC §2.

## Loop

1. **Pick** the ticket marked `doing` in PROGRESS.md, if any: an earlier session stopped mid-ticket, and its branch holds the work so far. Otherwise pick the first `todo` ticket whose PLAN dependencies are all `done` or `gate: H<n>`, and mark it `doing`.
2. **Read** the ticket, the SPEC sections it cites, and the code it touches.
3. **Branch** `t<N>-<slug>` from `main`, or check out the existing branch when resuming.
4. **Build** logic in `lib/interview/` test-first: see the test go red, then green. Commit in small steps with messages like `T<N>: <what>`.
5. **Verify:** `npm run verify` must be green (before T2, run the ticket's own commands), and every Accept item must be backed by a command you ran and its result.
6. **Review** tickets marked [review] with a fresh-context reviewer: a subagent if one is available, otherwise a separate pass that reads only the diff and the cited SPEC sections. Fix what it finds and verify again.
7. **Record** the ticket as `done` in PROGRESS.md with its evidence (commands, pass counts, key numbers), plus any Decisions and Needs-human lines. Fast-forward `main` to the branch.

## Decisions and escalation

When the SPEC is silent or ambiguous, take the simplest option that satisfies it, add one Decisions line to PROGRESS.md (ticket, choice, reason), and keep going.

Escalate only when the work needs one of the following. To escalate, add a Needs-human line, mark the ticket `blocked`, and move to the next unblocked ticket.
- Money or credentials beyond what env provides. Paid calls also need `PAID_TESTS_BUDGET_USD` above 0.
- Code copied from a source that SPEC §2 does not list as MIT or Apache-2.0.
- A relaxed validator, budget, security or evidence rule.
- A change to a contract in SPEC §3, §5, §6 or §8, to a content schema, or to an accepted ADR.

## Stop

- **The P1 Definition of Done holds:** update PROGRESS.md and stop. T15 and T20 write the release report.
- **A ticket fails acceptance after 3 distinct fix attempts:** mark it `blocked` with the error evidence and continue with the tickets that don't depend on it. Stop when no ticket can move, and summarize the blockers in PROGRESS.md.

## Hard rules

- Nothing leaves the machine except calls to the configured model providers: no analytics, telemetry or remote assets (SPEC §11). Verify's egress checks enforce this.
- Secrets live only in server env. Client code, logs, the ledger, localStorage and commits hold none, and verify scans the client bundle to check.
- Paid API calls run only from explicit paid scripts, within `PAID_TESTS_BUDGET_USD`, with the spend recorded in PROGRESS.md. Tests, CI and verify use mock providers.
- Validators, budget checks and the host/origin checks run in every production path. When a test fails, fix the code. A test changes only together with a SPEC change. The exception: upstream tests that assert behavior the SPEC removes (TD-2) are deleted together with that code, with a Decisions line.
- Report only what ran. Every "pass" names the command that produced it, and anything not run is marked "not executed".
- A test that passes only on a rerun has failed. Log it in PROGRESS.md and fix the cause in the same ticket.
- When human gates are pending, mark them pending. Only a human marks a gate passed.
- Scope is the tickets in PLAN. The options in SPEC §16.5 wait for their trigger and a human's approval.
