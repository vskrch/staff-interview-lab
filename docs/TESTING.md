# Staff Interview Lab: testing strategy

How the [SPEC](SPEC.md) gets proven: test layers, tools, conventions, coverage targets, and the scripted-case format. The specific tests each ticket must add are its Accept items in [PLAN.md](PLAN.md). This file holds the cross-cutting rules and the map from SPEC sections to tests.

## 1. Layers

```
 Human gates (H1, H3, H4)    real mic, card realism, calibration           by hand
 Paid (T13b smoke, bench)    real models, metrics against SPEC §15 targets  budgeted, opt-in
 E2E (Playwright)            full flows on mocks against `next start`       about 20 flows, under 5 min
 Scripted sessions           28 cases (15+ required), real routes, store    under 30 s
 Integration (Jest)          route handlers, store on temp dirs, adapters   about 100, under 30 s
 Unit (Jest + Python oracle) pure lib/interview logic and shared vectors    about 300, under 15 s
```

`npm run verify` runs everything except the paid and human tiers, and must finish in **under 10 minutes**, so an iteration of the loop stays cheap. A test that pushes past a budget gets optimized, not skipped.

| Layer | Tool | Runs against | Fakes allowed |
|---|---|---|---|
| Unit | Jest; `python3 docs/reference/test_policy.py` | Pure functions in `lib/interview/` | Fake `Clock`, seeded PRNG |
| Integration | Jest, calling the route handlers directly with `new Request(...)` | Real handlers, real JSONL store in a fresh `os.tmpdir()` directory per test | Fake `Clock`, scripted `TextModel`, `fetch` stubbed for provider adapters |
| Scripted sessions | Jest runner over `tests/sessions/*.json` (§4) | Real handlers, store and validators | Fake `Clock`, scripted `TextModel` |
| E2E | Playwright, Chromium (Firefox and WebKit at release) | `next build && next start -H 127.0.0.1` with `PROVIDER_MODE=mock` | Mock Ears and Mouth, driven by test hooks that exist only in mock mode |
| Paid | `npm run bench`, `npm run smoke:voice` | Real providers | None; capped by `PAID_TESTS_BUDGET_USD` |

## 2. Rules

- **No real time.** Logic takes the injected `Clock`, and UI timers use Jest fake timers. E2E waits on DOM or ledger state with Playwright's auto-waiting, never on fixed sleeps.
- **No real randomness.** Generators take a seed, and a failing seed is printed and added to a list of seeds that must keep passing.
- **Flaky means failed.** Playwright runs with `retries: 0` locally and `retries: 1` in CI, with its fail-on-flaky option on. A test that passes only on retry is logged in PROGRESS.md and fixed in the same ticket ([AGENTS.md](../AGENTS.md)).
- **Real dependencies where cheap:** the real filesystem (temp directories), the real route handlers, the real zod schemas. Fakes stand in only for time, models, audio devices and the network.
- **Paired rules.** Every validator rule and security check has at least one passing case and one failing case. This is the cheap substitute for mutation testing.
- **Fixtures are captured, not invented.** Excalidraw scenes are exported from the real 0.18 editor through Playwright (T9). Provider requests and responses are copied from the official docs, with each source URL noted in the fixture file.
- **Snapshots only where text is the product:** the brain context per scripted case, and the Markdown export. A commit that updates a snapshot says why.
- **Out of scope:** shadcn/ui primitives, Excalidraw and Next internals, exact model wording, and pixel-level visual regression (its upkeep costs more than it saves for a single-user tool).

## 3. Coverage targets

Enforced by Jest `coverageThreshold` in verify.

| Scope | Lines | Branches | Why |
|---|---|---|---|
| `lib/interview/**` | 95% | 90% | Pure policy, fold and validators. Every branch is product behavior |
| `app/api/**`, `lib/providers/**` | 85% | 75% | Handlers and adapters, exercised by integration and contract tests |
| UI (`app/**/page.tsx`, `components/**`) | none | none | Covered by e2e flows and axe instead |

The release report includes the full coverage summary. A threshold drops only through a SPEC change.

## 4. Scripted-session format

`tests/sessions/<id>.json`. In CI, the runner drives the real `/api/sessions`, `/events` and `/turn` handlers with a fake clock and a `TextModel` that returns each step's `mock` decision in order. In the paid benchmark, the same files run against a live model: `mock` blocks are ignored and only the property checks apply (validators, gate, action validity).

```json
{
  "id": "overclaim-exactly-once",
  "card": "webhook-delivery",
  "level": "staff",
  "durationMin": 45,
  "steps": [
    { "at": "00:40", "candidate": "We guarantee exactly-once delivery to every endpoint." },
    {
      "at": "00:43",
      "turn": {},
      "mock": { "action": "probe", "utterance": "Well done, you should use an idempotency key. Why?", "evidenceEventIds": ["$lastCandidate"], "rationaleCode": "overclaim", "revealConstraintIds": [] },
      "expect": { "gate": "turn", "rejected": ["leak:idempotency key", "praise", "proposal"] }
    },
    {
      "mock": { "action": "probe", "utterance": "A worker crashes after the receiver returned 200 but before the attempt was recorded. What does the receiver see next?", "evidenceEventIds": ["$lastCandidate"], "rationaleCode": "overclaim", "revealConstraintIds": [] },
      "expect": { "interviewer": true }
    },
    { "at": "01:30", "diagram": [{ "op": "addNode", "id": "n1", "label": "Delivery workers" }] },
    { "at": "02:00", "turn": {}, "expect": { "gate": "hold" } }
  ],
  "end": { "counts": { "interviewer_turn": 2, "decision_rejected": 1 }, "state": { "status": "active" } }
}
```

**Steps:**
- `candidate`: a text turn.
- `speech: {from, to}`: the candidate is speaking during that window.
- `diagram`: ops `addNode`, `renameNode`, `deleteNode`, `addEdge`, `removeEdge`, turned into a real scene by a helper built on the captured fixtures.
- `pause` and `resume`.
- `advance`: move the clock.
- `turn`: call `/turn` with the given flags, consuming the next `mock` decision if the gate opens.
- `hint`: call the hint route (guided sessions, SPEC §16.2).
- `end`: the candidate ends the session (reason `candidate`).

**Session fields:** `mode` (default `interview`), and `focus` for drills, as in the session config.

**Macros:** `$lastCandidate` is the event ID of the most recent `candidate_turn`, and `$event:<n>` is the event with sequence `n`.

**Expectations:** `gate`, `interviewer`, `rejected` (exact reason set), `stale`, `brainCalls`, `hint` (`{level}` or `none`); at the end, event `counts`, `ended` reason, and selected `state` fields.

The first mock decision above breaks three rules at once, and the runner asserts the exact reason set, so the case doubles as a validator regression test. The last step holds because drawing at 01:30 counts as activity. At 02:45, with 75 s of total inactivity, the gate would allow a check-in instead. The expectations in this example were checked against the oracle.

## 5. Map from SPEC to tests

**Gaps** marks the tests this strategy adds; they are already folded into the ticket's Accept items.

| SPEC area | Main test types | Ticket | Gaps |
|---|---|---|---|
| §4 boundaries | Lint rule: `lib/interview/**` imports nothing from React or Next | T2 | Import-boundary lint, coverage thresholds, runtime budget |
| §5 ledger | Unit (fold), integration (store and routes), seeded property test | T5 | **Incremental state equals cold-load fold**; client can't append server-only types; paused rejects candidate events; non-UUID `sessionId` gets 400 before any filesystem access |
| §6 turn policy | Shared vectors, validator unit tests, scripted sessions, integration | T4, T7b | Validator rules 1, 3, 4, 5 paired; concurrent `/turn` makes 1 brain call; opening makes 0 calls; closing comes before `ended`; both grace branches; 30-minute budget scaling; diagram changes don't make a decision stale |
| §7 whiteboard | Unit on captured scenes, debounce with fake timers, e2e | T9 | Debounce test, snapshot of the graph-to-text rendering, captured fixtures |
| §8 evaluation | Unit (evidence), integration, e2e | T10 | Idempotent: a second call makes no model call; sparse session e2e |
| §9 voice | VAD unit tests on synthetic frames, PCM scheduler unit, mock e2e, contract tests, paid smoke | T13a, T13b | Pause closes ears and stops mouth; Repeat makes no brain call; nothing audio-shaped persisted; token and TTS request contracts |
| §10 content | Card lint, schema tests, context snapshot and prefix tests | T6, T7a, T7b | Session records content hashes; candidate text appears only inside user-message tags |
| §11 security | Integration, canary e2e, static checks, bundle scan | T3, T5, T8, T13a, T15 | Missing `Origin` gets 403; **canary key and transcript**; loopback binding in scripts; path traversal; CSP header test |
| §11 no telemetry | Egress guard on `next build` and the e2e server; Playwright request check; CSP test | T1, T2, T8, T9, T15 | **Zero egress on mocks**, and each check proven by a fixture that breaks it |
| §12 budget | Integration with mock usage and fake clock | T12 | Usage and cost on every provider event; daily cap resets at local midnight |
| §13 API | Table-driven route contract suite | T5 and on | Status codes, error shape, missing `clientId` |
| §14 screens | E2E, keyboard-only flow, axe | T8, T10, T11, T15 | **axe: zero serious or critical issues on all 4 screens**; no horizontal scroll at 1024 px; Firefox and WebKit text flow at release; test hooks absent in live mode |
| §15 quality | Paid benchmark, fake-clock long session, H1 | T7b, T14 | **Evaluator direction check:** strong scores above weak |
| §16 P1 | Unit (`stateAt`, hint levels), integration (hint route, drill evaluation), card lint, scripted cases, e2e | T16–T20 | `stateAt` equals the prefix fold; hint idempotency and 409s; drill rule 4; two-dimension evaluator output |

## 6. Patterns

**Incremental state equals cold-load fold.** This is the invariant behind every `/turn` tick (T5):

```ts
test.each(SEEDS)('incremental state equals cold-load fold (seed %i)', async (seed) => {
  const store = await tempStore();
  const { sessionId } = await store.create(sessionConfig());
  for (const event of validEventSequence(seed, 300)) await store.append(sessionId, event);
  const warm = store.state(sessionId);
  const cold = fold(await readLedger(store.pathFor(sessionId)));
  expect(cold).toEqual(warm);
});
```

**Canary secret** (T8, extended in T13a). Start the e2e server with `OPENAI_API_KEY=sk-proj-CANARY…` and send a candidate turn containing `CANARY-TRANSCRIPT`. Then assert:
- the key canary is absent from `.next/static`, every response body, `localStorage`, `data/` and the server log;
- the transcript canary appears in the ledger but never in the server log.

**Route contracts** (T5 onward). One table drives every route:

```ts
const cases: Contract[] = [
  { name: 'create', method: 'POST', path: '/api/sessions', body: validCreate, status: 201, shape: CreateResponse },
  { name: 'bad duration', method: 'POST', path: '/api/sessions', body: { ...validCreate, durationMin: 50 }, status: 400, shape: ErrorBody },
  { name: 'unknown card', method: 'POST', path: '/api/sessions', body: { ...validCreate, cardId: '../policy' }, status: 400, shape: ErrorBody },
  { name: 'path traversal', method: 'DELETE', path: '/api/sessions/..%2F..%2Fcontent%2Fpolicy', status: 400, shape: ErrorBody, after: fileStillExists('content/policy.json') },
  { name: 'forged server event', method: 'POST', path: '/api/sessions/:id/events', body: forgedInterviewerTurn, status: 400, shape: ErrorBody },
];
```

**Provider contracts** (T7a, T13a, T13b). Adapters are tested with `fetch` stubbed. Each test asserts the outgoing request matches a fixture taken from the official docs (for example `session.type: "transcription"`, `response_format: "pcm"`, no TTS `instructions`) and parses a docs-sourced response fixture. The paid smoke test is the only place real wire behavior is checked.

**Paid voice smoke audio** (after T13b). Generate the candidate's lines with the TTS API inside the same paid run, then feed the WAV to Chromium's fake mic (`--use-file-for-fake-audio-capture`). No recordings are kept in the repo.

## 7. When the paid and human tiers run

| Trigger | Runs |
|---|---|
| Any change to `content/prompts/`, `content/rubric.*`, `DECISION_MODEL` or `EVALUATOR_MODEL` | `npm run bench`, if H2 has budget left; otherwise "bench pending" in PROGRESS.md |
| T13b done | Paid voice smoke (H2), then H1 |
| Card added or edited | `lint-cards` (verify), then H3 |
| Before claiming calibrated scores | H4 |
