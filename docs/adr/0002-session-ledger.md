# ADR-0002: Server-authoritative, append-only session ledger

**Status:** Accepted
**Date:** 2026-12-12
**Deciders:** Project owner (delegated to the principal-engineer kit review)

## Context

The base keeps interview state in a client-side Zustand store. The product needs:

- **Hidden card fields** (constraints, probes, leak phrases) that never reach the browser during a session ([SPEC §10](../SPEC.md#10-content)).
- **A complete, ordered record with stable IDs,** so the evaluator can cite evidence and the server can verify it ([SPEC §8](../SPEC.md#8-evaluation)).
- **Deterministic replay** for tests: a 60-minute fake-clock session must reproduce equal state ([PLAN T7b](../PLAN.md#t7b-turn-loop-and-scripted-sessions-review)).
- **Recovery** from a crash or a closed tab without losing the session or miscounting time, and sessions kept across restarts.
- Provider connections that hold no state, so every model call can be rebuilt from server state ([ADR-0001](0001-voice-pipeline.md)).
- **Budget enforcement on the server,** and delete that removes everything.
- One local user, light load: about 1–3 requests per second per open session, and 1–2 MB per session ([DESIGN §3](../DESIGN.md#3-estimates)).

## Decision

The server owns all session state as an **append-only event ledger, one JSONL file per session**. The client holds a read-only projection and changes state only by appending events. The client keeps in sync with a **1-second pull tick** to `POST /turn`, plus the responses to its own requests. Rules are in [SPEC §5](../SPEC.md#5-session-ledger).

## Options considered

### Option A: client-owned state (the base)

| Dimension | Assessment |
|---|---|
| Complexity | Low |
| Durability | Lost when the tab closes, unless written to localStorage |
| Replay and evidence | Event IDs come from the client, so the server can't verify them |
| Hidden data | The card would have to reach the client |
| Scalability | n/a |

**Pros:** least code; the base already works this way.
**Cons:** breaks the hidden-card, evidence and budget requirements.

### Option B: server mutable session document (one JSON file per session, rewritten on every change)

| Dimension | Assessment |
|---|---|
| Complexity | Low to medium: needs atomic write-and-rename |
| Durability | Good with atomic rename; one bad write loses the whole state |
| Replay and evidence | No history unless an event list is embedded, which turns it into an event log anyway |
| Dependencies | None |
| Scalability | Last writer wins under concurrency |

**Pros:** the simplest server model.
**Cons:** no replay and no audit trail; idempotency has to be bolted on.

### Option C: server append-only ledger in JSONL files (chosen)

| Dimension | Assessment |
|---|---|
| Complexity | Medium: event schemas, fold, in-memory projection |
| Durability | Appends are durable; a truncated final line is tolerated |
| Replay and evidence | Replay is `fold(events)`, and event IDs are stable and checked by the server |
| Dependencies | None. The file is the export, and deleting is removing one file |
| Scalability | Queries across sessions need a scan; fine for hundreds of sessions |

**Pros:** exactly the event model the evaluator and the tests need; crash-safe; human-readable.
**Cons:** every state change needs an event type and schema; the history list scans files.

### Option D: server append-only ledger in SQLite

| Dimension | Assessment |
|---|---|
| Complexity | Medium, plus schema migrations |
| Durability | Transactional |
| Replay and evidence | Same as C |
| Dependencies | `better-sqlite3` (native addon), or the built-in `node:sqlite`, whose stability level should be checked for Node 26 |
| Scalability | Indexed queries across sessions |

**Pros:** queryable history; transactions.
**Cons:** a dependency and migrations for queries P0 doesn't need; deleting a session means deleting rows and compacting.

### Sync sub-decision: 1-second pull tick vs push (SSE or WebSocket)

Pull keeps every route stateless and needs no server-held connections or per-session timers. Its cost is about 1 request per second over loopback and up to 1 s of delay for silence check-ins only, since normal turns return in the `/turn` response. Push suits multi-user hosting.

## Trade-off analysis

A fails the hard requirements. B saves little over C, and it would grow an event list anyway to meet the evidence and replay needs.

C and D share the event model. The choice is purely storage. JSONL wins for P0 on no dependencies, delete-by-file, and the export being the file itself. SQLite's advantage, queries, has no P0 use. Swapping storage later is cheap because the ledger sits behind a store interface.

## Consequences

- **Easier:** replay tests, crash recovery, export, evidence validation by event ID, budget accounting from the ledger, debugging by reading one file.
- **Harder:**
  - every new behavior needs an event type with a zod schema;
  - `fold` must stay deterministic, and fast through the in-memory projection;
  - the history list scans files.
  - **Event schemas evolve:** each event carries a schema version `v`, older versions are upcast in the loader, and stored lines are never rewritten (SPEC §5).
- **Revisit when:** history needs search or filters, or passes about 1,000 sessions (move to SQLite behind the same store interface, [TD-19](../TECH_DEBT.md#register)); or multi-user hosting arrives (Postgres, push, and leases held outside the process, [TD-20](../TECH_DEBT.md#register)).

## Action items

1. [ ] Implement the ledger, fold, in-memory projection, lease and recovery pause ([PLAN T5](../PLAN.md#t5-session-ledger-review)).
2. [ ] Add `v` to the event envelope, with an upcast step in the loader (T5).
3. [ ] Prove replay determinism with the 60-minute fake-clock session (T7b).
