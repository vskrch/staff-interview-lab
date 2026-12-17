/** @jest-environment node */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fs from "node:fs";
import { fold } from "../fold";
import {
  FakeClock,
  LedgerError,
  LedgerStore,
  type StoreLogger,
} from "../store";
import { openingDecision } from "../turn";
import { loadContent } from "../content";
import type { SessionConfig, SessionEvent } from "../types";

const content = loadContent();
const card = content.cardsById.get("webhook-delivery")!;

let counter = 0;
function uuid(prefix = "0000"): string {
  counter += 1;
  const tail = String(counter).padStart(12, "0");
  return `${prefix}0000-0000-4000-8000-${tail}`;
}

interface Harness {
  dir: string;
  clock: FakeClock;
  store: LedgerStore;
  logs: { level: string; message: string; fields?: Record<string, unknown> }[];
  sessionId: string;
  cleanup: () => void;
}

function makeLogger(logs: Harness["logs"]): StoreLogger {
  return {
    info: (message, fields) => logs.push({ level: "info", message, fields }),
    warn: (message, fields) => logs.push({ level: "warn", message, fields }),
    error: (message, fields) => logs.push({ level: "error", message, fields }),
  };
}

function configFor(sessionId: string): SessionConfig {
  return {
    sessionId,
    cardId: card.id,
    cardVersion: card.version,
    level: "staff",
    mode: "interview",
    input: "text",
    durationMin: 45,
    content: content.refs,
  };
}

async function setup(
  options: { recoveryPauseS?: number; leaseS?: number } = {},
): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "store-test-"));
  const clock = new FakeClock("2026-12-12T10:00:00.000Z");
  const logs: Harness["logs"] = [];
  const sessionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const store = new LedgerStore({
    dir,
    clock,
    logger: makeLogger(logs),
    leaseS: options.leaseS ?? 10,
    recoveryPauseS: options.recoveryPauseS ?? 30,
  });
  const startedEventId = "11111111-1111-4111-8111-111111111111";
  await store.create(
    configFor(sessionId),
    {
      ...openingDecision({
        prompt: card.prompt,
        policy: content.policy,
        sessionStartedEventId: startedEventId,
      }),
    },
    { startedEventId },
  );
  return {
    dir,
    clock,
    store,
    logs,
    sessionId,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function candidate(
  h: Harness,
  text = "Start with the API.",
): Promise<SessionEvent> {
  return h.store.append(h.sessionId, {
    type: "candidate_turn",
    payload: {
      text,
      source: "text",
      startedAt: h.clock.now().toISOString(),
      endedAt: h.clock.now().toISOString(),
    },
    origin: "client",
    eventId: uuid(),
  });
}

function expectLedger(cause: unknown): LedgerError {
  expect(cause).toBeInstanceOf(LedgerError);
  return cause as LedgerError;
}

describe("create and append", () => {
  it("creates session_started plus the opening turn", async () => {
    const h = await setup();
    try {
      const events = h.store.events(h.sessionId);
      expect(events.map((e) => e.type)).toEqual([
        "session_started",
        "interviewer_turn",
      ]);
      expect(events[0]!.sequence).toBe(1);
      expect(events[1]!.sequence).toBe(2);
    } finally {
      h.cleanup();
    }
  });

  it("writes the ledger owner-only", async () => {
    const h = await setup();
    try {
      const mode = fs.statSync(h.store.pathFor(h.sessionId)).mode & 0o777;
      expect(mode).toBe(0o600);
    } finally {
      h.cleanup();
    }
  });

  it("tightens an existing ledger file on the next append", async () => {
    const h = await setup();
    try {
      const file = h.store.pathFor(h.sessionId);
      fs.chmodSync(file, 0o644);
      await candidate(h);
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    } finally {
      h.cleanup();
    }
  });

  it("refuses to create the same session twice", async () => {
    const h = await setup();
    try {
      await expect(
        h.store.create(configFor(h.sessionId), {
          action: "wait",
          utterance: "",
          revealConstraintIds: [],
          evidenceEventIds: [],
          rationaleCode: "requirement_gap",
        }),
      ).rejects.toMatchObject({ status: 409, code: "state_conflict" });
    } finally {
      h.cleanup();
    }
  });

  it("is idempotent for a duplicate eventId and writes one line", async () => {
    const h = await setup();
    try {
      const eventId = uuid();
      const first = await h.store.append(h.sessionId, {
        type: "provider_event",
        payload: { kind: "reconnect", detail: {} },
        origin: "client",
        eventId,
      });
      const second = await h.store.append(h.sessionId, {
        type: "provider_event",
        payload: { kind: "reconnect", detail: {} },
        origin: "client",
        eventId,
      });
      expect(second.sequence).toBe(first.sequence);
      const raw = readFileSync(join(h.dir, `${h.sessionId}.jsonl`), "utf8")
        .trim()
        .split("\n");
      expect(raw.filter((line) => line.includes(eventId))).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  it("rejects a stale expectedVersion with 409 and the current version", async () => {
    const h = await setup();
    try {
      const cause = await h.store
        .append(h.sessionId, {
          type: "provider_event",
          payload: { kind: "reconnect", detail: {} },
          origin: "client",
          eventId: uuid(),
          expectedVersion: 1,
        })
        .catch((error: unknown) => error);
      const ledger = expectLedger(cause);
      expect(ledger.status).toBe(409);
      expect(ledger.code).toBe("version_conflict");
      expect(ledger.extra.currentVersion).toBe(2);
    } finally {
      h.cleanup();
    }
  });

  it("rejects a candidate event after the session ended", async () => {
    const h = await setup();
    try {
      h.clock.advance(1000);
      await h.store.append(h.sessionId, {
        type: "ended",
        payload: { reason: "candidate" },
        origin: "client",
        eventId: uuid(),
      });
      h.clock.advance(1000);
      const cause = await h.store
        .append(h.sessionId, {
          type: "candidate_turn",
          payload: {
            text: "late",
            source: "text",
            startedAt: h.clock.now().toISOString(),
            endedAt: h.clock.now().toISOString(),
          },
          origin: "client",
          eventId: uuid(),
        })
        .catch((error: unknown) => error);
      expect(expectLedger(cause).status).toBe(409);
    } finally {
      h.cleanup();
    }
  });

  it("rejects client-only violations with 400", async () => {
    const h = await setup();
    try {
      const serverOnly = await h.store
        .append(h.sessionId, {
          type: "interviewer_turn",
          payload: {
            decision: {
              action: "wait",
              utterance: "",
              revealConstraintIds: [],
              evidenceEventIds: [],
              rationaleCode: "requirement_gap",
            },
            basedOnVersion: 2,
            usage: { costUsd: 0 },
          },
          origin: "client",
          eventId: uuid(),
        })
        .catch((error: unknown) => error);
      expect(expectLedger(serverOnly).status).toBe(400);

      const recoveryPause = await h.store
        .append(h.sessionId, {
          type: "paused",
          payload: {
            reason: "recovery",
            effectiveAt: h.clock.now().toISOString(),
          },
          origin: "client",
        })
        .catch((error: unknown) => error);
      expect(expectLedger(recoveryPause).status).toBe(400);

      const serverEnd = await h.store
        .append(h.sessionId, {
          type: "ended",
          payload: { reason: "time" },
          origin: "client",
        })
        .catch((error: unknown) => error);
      expect(expectLedger(serverEnd).status).toBe(400);
    } finally {
      h.cleanup();
    }
  });

  it("rejects a candidate event while paused", async () => {
    const h = await setup();
    try {
      h.clock.advance(1000);
      await h.store.append(h.sessionId, {
        type: "paused",
        payload: { reason: "candidate" },
        origin: "client",
      });
      const cause = await h.store
        .append(h.sessionId, {
          type: "candidate_turn",
          payload: {
            text: "while paused",
            source: "text",
            startedAt: h.clock.now().toISOString(),
            endedAt: h.clock.now().toISOString(),
          },
          origin: "client",
          eventId: uuid(),
        })
        .catch((error: unknown) => error);
      expect(expectLedger(cause).status).toBe(409);
    } finally {
      h.cleanup();
    }
  });

  it("rejects a different event type on an existing eventId", async () => {
    const h = await setup();
    try {
      const eventId = uuid();
      const first = await h.store.append(h.sessionId, {
        type: "provider_event",
        payload: { kind: "reconnect", detail: {} },
        origin: "client",
        eventId,
      });
      const cause = await h.store
        .append(h.sessionId, {
          type: "candidate_turn",
          payload: {
            text: "Reused id.",
            source: "text",
            startedAt: h.clock.now().toISOString(),
            endedAt: h.clock.now().toISOString(),
          },
          origin: "client",
          eventId,
        })
        .catch((error: unknown) => error);
      expect(expectLedger(cause).status).toBe(409);
      expect(h.store.events(h.sessionId).at(-1)?.eventId).toBe(first.eventId);
    } finally {
      h.cleanup();
    }
  });

  it("rejects an append when the session moved since the decision opened", async () => {
    const h = await setup();
    try {
      const before = h.store.state(h.sessionId).version;
      await candidate(h);
      const cause = await h.store
        .append(h.sessionId, {
          type: "provider_event",
          payload: { kind: "reconnect", detail: {} },
          origin: "server",
          requireUninterruptedSince: before,
        })
        .catch((error: unknown) => error);
      expect(expectLedger(cause).status).toBe(409);
      const allowed = await h.store.append(h.sessionId, {
        type: "provider_event",
        payload: { kind: "reconnect", detail: {} },
        origin: "server",
        requireUninterruptedSince: before + 1,
      });
      expect(allowed.sequence).toBe(before + 2);
    } finally {
      h.cleanup();
    }
  });

  it("leaves no partial events when a batch precondition fails", async () => {
    const h = await setup();
    try {
      const before = h.store.state(h.sessionId).version;
      await candidate(h);
      const batch = [
        {
          type: "phase_changed" as const,
          payload: {
            from: "requirements",
            to: "estimation",
            reason: "decision",
          },
          origin: "server" as const,
          requireUninterruptedSince: before,
        },
        {
          type: "interviewer_turn" as const,
          payload: {
            decision: {
              action: "wait",
              utterance: "",
              revealConstraintIds: [],
              evidenceEventIds: [],
              rationaleCode: "requirement_gap",
            },
            basedOnVersion: before,
            usage: { costUsd: 0 },
          },
          origin: "server" as const,
          requireUninterruptedSince: before,
        },
      ];
      await expect(h.store.appendAll(h.sessionId, batch)).rejects.toMatchObject(
        { status: 409 },
      );
      const events = h.store.events(h.sessionId);
      expect(events.filter((e) => e.type === "phase_changed")).toHaveLength(0);
      expect(events.filter((e) => e.type === "interviewer_turn")).toHaveLength(
        1,
      );
      const cold = new LedgerStore({ dir: h.dir, clock: h.clock });
      expect(cold.state(h.sessionId)).toEqual(h.store.state(h.sessionId));
    } finally {
      h.cleanup();
    }
  });

  it("appends a valid batch atomically and keeps a cold fold equal", async () => {
    const h = await setup();
    try {
      const before = h.store.state(h.sessionId).version;
      const appended = await h.store.appendAll(h.sessionId, [
        {
          type: "phase_changed",
          payload: {
            from: "requirements",
            to: "estimation",
            reason: "decision",
          },
          origin: "server",
          requireUninterruptedSince: before,
        },
        {
          type: "interviewer_turn",
          payload: {
            decision: {
              action: "wait",
              utterance: "",
              revealConstraintIds: [],
              evidenceEventIds: [],
              rationaleCode: "requirement_gap",
            },
            basedOnVersion: before,
            usage: { costUsd: 0 },
          },
          origin: "server",
          requireUninterruptedSince: before,
        },
      ]);
      expect(appended.map((event) => event.sequence)).toEqual([3, 4]);
      const cold = new LedgerStore({ dir: h.dir, clock: h.clock });
      expect(cold.state(h.sessionId)).toEqual(h.store.state(h.sessionId));
      expect(cold.state(h.sessionId).phase).toBe("estimation");
    } finally {
      h.cleanup();
    }
  });

  it("rejects a candidate pause that carries effectiveAt", async () => {
    const h = await setup();
    try {
      const cause = await h.store
        .append(h.sessionId, {
          type: "paused",
          payload: {
            reason: "candidate",
            effectiveAt: h.clock.now().toISOString(),
          },
          origin: "client",
          eventId: uuid(),
        })
        .catch((error: unknown) => error);
      expect(expectLedger(cause).status).toBe(400);
    } finally {
      h.cleanup();
    }
  });

  it("rejects a stale diagram revision", async () => {
    const h = await setup();
    try {
      const graph = { nodes: [], edges: [], unknowns: [] };
      await h.store.append(h.sessionId, {
        type: "diagram_revision",
        payload: { clientSeq: 5, scene: [], graph },
        origin: "client",
        eventId: uuid(),
      });
      const cause = await h.store
        .append(h.sessionId, {
          type: "diagram_revision",
          payload: { clientSeq: 5, scene: [], graph },
          origin: "client",
          eventId: uuid(),
        })
        .catch((error: unknown) => error);
      const ledger = expectLedger(cause);
      expect(ledger.code).toBe("stale_diagram");
      expect(ledger.extra.latestClientSeq).toBe(5);
    } finally {
      h.cleanup();
    }
  });
});

describe("elapsed time and pause", () => {
  it("excludes a paused interval from activeElapsedMs", async () => {
    const h = await setup();
    try {
      h.clock.advance(10_000);
      await candidate(h);
      h.clock.advance(30_000);
      await h.store.append(h.sessionId, {
        type: "paused",
        payload: { reason: "candidate" },
        origin: "client",
      });
      h.clock.advance(60_000);
      await h.store.append(h.sessionId, {
        type: "resumed",
        payload: {},
        origin: "client",
      });
      h.clock.advance(5_000);
      await h.store.append(h.sessionId, {
        type: "ended",
        payload: { reason: "candidate" },
        origin: "client",
      });
      expect(h.store.state(h.sessionId).activeElapsedMs).toBe(45_000);
    } finally {
      h.cleanup();
    }
  });

  it("starts a recovery pause at the last contact and excludes the gap", async () => {
    const h = await setup({ recoveryPauseS: 30, leaseS: 10 });
    try {
      h.clock.advance(10_000);
      await candidate(h);
      const lastContact = h.clock.now().getTime();
      // A different client, long after the last event.
      h.clock.advance(120_000);
      const snapshot = await h.store.beginRequest(h.sessionId, uuid("cccc"));
      expect(snapshot.recovered).toBe(true);
      const paused = h.store
        .events(h.sessionId)
        .filter((e) => e.type === "paused")
        .at(-1)!;
      expect(paused.payload.reason).toBe("recovery");
      expect(paused.payload.effectiveAt).toBe(
        new Date(lastContact).toISOString(),
      );
      // 10s before contact + 40s from pause boundary is not counted after.
      h.clock.advance(60_000);
      await h.store.append(h.sessionId, {
        type: "resumed",
        payload: {},
        origin: "client",
      });
      h.clock.advance(10_000);
      await h.store.append(h.sessionId, {
        type: "ended",
        payload: { reason: "candidate" },
        origin: "client",
      });
      expect(h.store.state(h.sessionId).activeElapsedMs).toBe(20_000);
    } finally {
      h.cleanup();
    }
  });
});

describe("leases", () => {
  it("blocks a second client, then allows takeover after leaseS", async () => {
    const h = await setup({ leaseS: 10 });
    try {
      h.clock.advance(1000);
      await h.store.beginRequest(h.sessionId, uuid("cccc"));
      h.clock.advance(5000);
      const blocked = await h.store
        .beginRequest(h.sessionId, uuid("dddd"))
        .catch((error: unknown) => error);
      const ledger = expectLedger(blocked);
      expect(ledger.status).toBe(409);
      expect(ledger.code).toBe("session_open_elsewhere");
      h.clock.advance(11_000);
      const takeover = await h.store.beginRequest(h.sessionId, uuid("dddd"));
      expect(takeover.state.sessionId).toBe(h.sessionId);

      h.clock.advance(11_000);
      const owner = uuid("cccc");
      await h.store.beginRequest(h.sessionId, owner);
      const blockedDelete = await h.store
        .remove(h.sessionId, uuid("dddd"))
        .catch((error: unknown) => error);
      expect(expectLedger(blockedDelete).status).toBe(409);
      expect(expectLedger(blockedDelete).code).toBe("session_open_elsewhere");
      expect(existsSync(h.store.pathFor(h.sessionId))).toBe(true);
      await h.store.remove(h.sessionId, owner);
      expect(existsSync(h.store.pathFor(h.sessionId))).toBe(false);
    } finally {
      h.cleanup();
    }
  });
});

describe("cold load", () => {
  it("lists and reads a session from a new store instance", async () => {
    const h = await setup();
    try {
      await candidate(h, "Survives a restart.");
      const restarted = new LedgerStore({ dir: h.dir, clock: h.clock });
      const list = restarted.list();
      expect(list).toHaveLength(1);
      expect(list[0]!.sessionId).toBe(h.sessionId);
      expect(restarted.state(h.sessionId)).toEqual(h.store.state(h.sessionId));
    } finally {
      h.cleanup();
    }
  });

  it("drops a truncated final line and logs it", async () => {
    const h = await setup();
    try {
      await candidate(h);
      const file = join(h.dir, `${h.sessionId}.jsonl`);
      const text = readFileSync(file, "utf8");
      writeFileSync(file, `${text}{"v":1,"eventId":"trunc`);
      const fresh = new LedgerStore({
        dir: h.dir,
        clock: h.clock,
        logger: h.store["logger"],
      });
      expect(fresh.state(h.sessionId).sessionId).toBe(h.sessionId);
      expect(
        h.logs.some(
          (entry) => entry.message === "ledger_truncated_line_dropped",
        ),
      ).toBe(true);
    } finally {
      h.cleanup();
    }
  });

  it("appends cleanly after dropping a truncated final line", async () => {
    const h = await setup();
    try {
      await candidate(h);
      const file = join(h.dir, `${h.sessionId}.jsonl`);
      const text = readFileSync(file, "utf8");
      writeFileSync(file, `${text}{"v":1,"eventId":"trunc`);
      const fresh = new LedgerStore({ dir: h.dir, clock: h.clock });
      expect(fresh.state(h.sessionId).sessionId).toBe(h.sessionId);
      const appended = await fresh.append(h.sessionId, {
        type: "provider_event",
        payload: { kind: "reconnect", detail: {} },
        origin: "client",
        eventId: uuid(),
      });
      expect(appended.sequence).toBe(4);
      const again = new LedgerStore({ dir: h.dir, clock: h.clock });
      expect(again.events(h.sessionId)).toHaveLength(4);
      expect(again.state(h.sessionId)).toEqual(fresh.state(h.sessionId));
    } finally {
      h.cleanup();
    }
  });

  it("matches a cold fold right after create even when the clock advances", async () => {
    const dir = mkdtempSync(join(tmpdir(), "store-test-"));
    try {
      let tick = Date.parse("2026-12-12T10:00:00.000Z");
      const stepping = { now: () => new Date((tick += 5)) };
      const store = new LedgerStore({
        dir,
        clock: stepping,
        leaseS: 10,
        recoveryPauseS: 30,
      });
      const sessionId = "99999999-9999-4999-8999-999999999999";
      const startedEventId = "88888888-8888-4888-8888-888888888888";
      await store.create(
        configFor(sessionId),
        openingDecision({
          prompt: card.prompt,
          policy: content.policy,
          sessionStartedEventId: startedEventId,
        }),
        { startedEventId },
      );
      expect(store.state(sessionId)).toEqual(fold(store.events(sessionId)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps a valid final line without a newline appendable", async () => {
    const h = await setup();
    try {
      await candidate(h);
      const file = join(h.dir, `${h.sessionId}.jsonl`);
      writeFileSync(file, readFileSync(file, "utf8").trimEnd());
      const fresh = new LedgerStore({ dir: h.dir, clock: h.clock });
      expect(fresh.events(h.sessionId)).toHaveLength(3);
      const appended = await fresh.append(h.sessionId, {
        type: "provider_event",
        payload: { kind: "reconnect", detail: {} },
        origin: "client",
        eventId: uuid(),
      });
      expect(appended.sequence).toBe(4);
      const again = new LedgerStore({ dir: h.dir, clock: h.clock });
      expect(again.events(h.sessionId)).toHaveLength(4);
      expect(again.state(h.sessionId)).toEqual(fresh.state(h.sessionId));
    } finally {
      h.cleanup();
    }
  });

  it("fails closed when the torn tail cannot be repaired", async () => {
    const h = await setup();
    const file = join(h.dir, `${h.sessionId}.jsonl`);
    try {
      await candidate(h);
      writeFileSync(
        file,
        `${readFileSync(file, "utf8")}{"v":1,"eventId":"trunc`,
      );
      fs.chmodSync(file, 0o400);
      const fresh = new LedgerStore({ dir: h.dir, clock: h.clock });
      const cause = await Promise.resolve()
        .then(() => fresh.state(h.sessionId))
        .catch((error: unknown) => error);
      expect(cause).toBeInstanceOf(LedgerError);
      expect((cause as LedgerError).status).toBe(500);
      expect((cause as LedgerError).code).toBe("storage_error");
    } finally {
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        // The file may not exist if setup failed.
      }
      h.cleanup();
    }
  });

  it("fails the load when the final line is valid JSON but not a valid event", async () => {
    const h = await setup();
    try {
      const file = join(h.dir, `${h.sessionId}.jsonl`);
      const lines = readFileSync(file, "utf8").trimEnd().split("\n");
      lines[1] = JSON.stringify({
        v: 1,
        eventId: uuid(),
        sessionId: h.sessionId,
        sequence: 2,
        serverTime: "2026-12-12T10:00:00.000Z",
        type: "candidate_turn",
        payload: { text: 7 },
      });
      writeFileSync(file, `${lines.join("\n")}\n`);
      const fresh = new LedgerStore({ dir: h.dir, clock: h.clock });
      let message = "";
      let code = "";
      try {
        fresh.state(h.sessionId);
      } catch (error) {
        message = (error as Error).message;
        code = (error as LedgerError).code;
      }
      expect(message).toContain("line 2");
      expect(code).toBe("ledger_corrupt");
    } finally {
      h.cleanup();
    }
  });

  it("fails a corrupt middle line and names it", async () => {
    const h = await setup();
    try {
      await candidate(h);
      const file = join(h.dir, `${h.sessionId}.jsonl`);
      const lines = readFileSync(file, "utf8").trimEnd().split("\n");
      lines[1] = "{not json";
      writeFileSync(file, `${lines.join("\n")}\n`);
      const fresh = new LedgerStore({ dir: h.dir, clock: h.clock });
      let message = "";
      try {
        fresh.state(h.sessionId);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain("line 2");
    } finally {
      h.cleanup();
    }
  });

  it("does not re-read the file on appends after a cold load", async () => {
    const h = await setup();
    try {
      const fresh = new LedgerStore({ dir: h.dir, clock: h.clock });
      fresh.state(h.sessionId);
      const spy = jest.spyOn(fs, "readFileSync");
      await fresh.append(h.sessionId, {
        type: "provider_event",
        payload: { kind: "reconnect", detail: {} },
        origin: "client",
        eventId: uuid(),
      });
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    } finally {
      h.cleanup();
    }
  });

  it("upcasts an older payload in memory and leaves the file byte-identical", async () => {
    const h = await setup();
    try {
      await candidate(h);
      const file = join(h.dir, `${h.sessionId}.jsonl`);
      const lines = readFileSync(file, "utf8").trimEnd().split("\n");
      const old = {
        v: 0,
        eventId: uuid(),
        sessionId: h.sessionId,
        sequence: 4,
        serverTime: h.clock.now().toISOString(),
        type: "interviewer_turn",
        payload: {
          decision: {
            action: "wait",
            utterance: "",
            revealConstraintIds: [],
            evidenceEventIds: [],
            rationaleCode: "silence_checkin",
          },
          usage: { costUsd: 0 },
        },
      };
      lines.push(JSON.stringify(old));
      writeFileSync(file, `${lines.join("\n")}\n`);
      const before = readFileSync(file);
      const fresh = new LedgerStore({
        dir: h.dir,
        clock: h.clock,
        logger: h.store["logger"],
      });
      const state = fresh.state(h.sessionId);
      expect(state.version).toBe(4);
      expect(h.logs.some((entry) => entry.message === "ledger_upcast")).toBe(
        true,
      );
      expect(readFileSync(file).equals(before)).toBe(true);
    } finally {
      h.cleanup();
    }
  });
});

describe("concurrency and validation", () => {
  it("writes 50 concurrent appends with gapless sequences", async () => {
    const h = await setup();
    try {
      const results = await Promise.all(
        Array.from({ length: 50 }, (_, index) =>
          h.store.append(h.sessionId, {
            type: "provider_event",
            payload: { kind: "reconnect", detail: { index } },
            origin: "client",
            eventId: uuid(),
          }),
        ),
      );
      const sequences = h.store.events(h.sessionId).map((e) => e.sequence);
      expect(sequences).toEqual(
        Array.from({ length: 52 }, (_, index) => index + 1),
      );
      expect(new Set(results.map((r) => r.sequence)).size).toBe(50);
    } finally {
      h.cleanup();
    }
  });

  it("rejects a non-UUID id without touching the filesystem", async () => {
    const h = await setup();
    try {
      const stored = jest.spyOn(fs, "existsSync");
      const read = jest.spyOn(fs, "readFileSync");
      const cause = await h.store
        .append("../escape", {
          type: "provider_event",
          payload: { kind: "reconnect", detail: {} },
          origin: "client",
        })
        .catch((error: unknown) => error);
      expect(expectLedger(cause).status).toBe(400);
      expect(stored).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      stored.mockRestore();
      read.mockRestore();
    } finally {
      h.cleanup();
    }
  });

  it("fills activeElapsedMs exactly as a reloaded fold does (20 seeds)", async () => {
    for (let seed = 0; seed < 20; seed += 1) {
      const h = await setup();
      try {
        let random = seed + 1;
        const next = () => {
          random = (random * 1103515245 + 12345) % 2147483648;
          return random / 2147483648;
        };
        for (let step = 0; step < 12; step += 1) {
          h.clock.advance(Math.floor(next() * 5000) + 1);
          const choice = next();
          if (choice < 0.5) {
            await h.store.append(h.sessionId, {
              type: "candidate_turn",
              payload: {
                text: `turn ${String(step)}`,
                source: "text",
                startedAt: h.clock.now().toISOString(),
                endedAt: h.clock.now().toISOString(),
              },
              origin: "client",
              eventId: uuid(),
            });
          } else if (choice < 0.75) {
            await h.store.append(h.sessionId, {
              type: "provider_event",
              payload: {
                kind: "latency",
                detail: { step },
                usage: { costUsd: 0.01 },
              },
              origin: "client",
              eventId: uuid(),
            });
          } else {
            await h.store.append(h.sessionId, {
              type: "diagram_revision",
              payload: {
                clientSeq: step + 1,
                scene: [],
                graph: { nodes: [], edges: [], unknowns: [] },
              },
              origin: "client",
              eventId: uuid(),
            });
          }
        }
        const live = h.store.state(h.sessionId);
        const reloaded = new LedgerStore({ dir: h.dir, clock: h.clock });
        expect(reloaded.state(h.sessionId)).toEqual(live);
        expect(reloaded.state(h.sessionId).version).toBe(
          h.store.events(h.sessionId).length,
        );
      } finally {
        h.cleanup();
      }
    }
  });
});

describe("list and remove", () => {
  it("skips files whose names are not UUIDs and sorts newest first", async () => {
    const h = await setup();
    try {
      writeFileSync(join(h.dir, "notes.txt"), "ignore me");
      writeFileSync(join(h.dir, "not-a-uuid.jsonl"), "{}\n");
      h.clock.advance(1000);
      const second = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      await h.store.create(configFor(second), {
        action: "wait",
        utterance: "",
        revealConstraintIds: [],
        evidenceEventIds: [],
        rationaleCode: "requirement_gap",
      });
      const list = h.store.list();
      expect(list.map((item) => item.sessionId)).toEqual([second, h.sessionId]);
    } finally {
      h.cleanup();
    }
  });

  it("removes a session and its file, and 404s a second time", async () => {
    const h = await setup();
    try {
      const file = join(h.dir, `${h.sessionId}.jsonl`);
      await h.store.remove(h.sessionId);
      expect(existsSync(file)).toBe(false);
      await expect(h.store.remove(h.sessionId)).rejects.toMatchObject({
        status: 404,
      });
    } finally {
      h.cleanup();
    }
  });
});

describe("fold stability", () => {
  it("folds the same events to deep-equal states twice", async () => {
    const h = await setup();
    try {
      await candidate(h);
      const events = h.store.events(h.sessionId);
      expect(fold(events)).toEqual(fold(events));
    } finally {
      h.cleanup();
    }
  });
});
