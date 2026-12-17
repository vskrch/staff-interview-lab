/**
 * Append-only JSONL session ledger with an in-memory projection (SPEC §5).
 * One file per session; the file is replayed only on a cold load.
 */
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { applyEvent, fold } from "./fold";
import {
  CLIENT_EVENT_TYPES,
  CURRENT_EVENT_VERSION,
  parseLedgerLine,
  payloadSchemas,
  serializeEvent,
  sessionConfigSchema,
} from "./events";
import type {
  EventPayloadMap,
  EventType,
  SessionConfig,
  SessionEvent,
  SessionState,
  SessionStatus,
  TurnDecision,
} from "./types";

export class LedgerError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "LedgerError";
  }
}

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export class FakeClock implements Clock {
  private current: number;
  constructor(start: string | Date) {
    this.current =
      typeof start === "string" ? Date.parse(start) : start.getTime();
  }
  now(): Date {
    return new Date(this.current);
  }
  advance(ms: number): void {
    this.current += ms;
  }
  set(iso: string | Date): void {
    this.current = typeof iso === "string" ? Date.parse(iso) : iso.getTime();
  }
}

export interface StoreLogger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

const silentLogger: StoreLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export interface StoreOptions {
  dir?: string;
  clock?: Clock;
  logger?: StoreLogger;
  /** Lease and recovery windows in seconds, from content/policy.json. */
  leaseS?: number;
  recoveryPauseS?: number;
}

interface LoadedSession {
  events: SessionEvent[];
  state: SessionState;
  ids: Map<string, SessionEvent>;
  /** The loaded file ended on a complete line with no newline; terminate it. */
  needsNewline: boolean;
}

export interface AppendInput {
  eventId?: string;
  expectedVersion?: number;
  type: EventType;
  payload: unknown;
  v?: number;
  origin: "client" | "server";
  /**
   * Server appends that must not run once the session left this status, so a
   * pause or end landing during a slow call cannot be raced by the append.
   */
  requireStatus?: SessionStatus;
  /**
   * Reject the append if a candidate_turn, pause, resume or end landed after
   * this sequence, checked under the same store lock as the write.
   */
  requireUninterruptedSince?: number;
}

export interface LedgerTransaction {
  state(): SessionState;
  events(): SessionEvent[];
  append(input: AppendInput): SessionEvent;
}

export interface SessionSummary {
  sessionId: string;
  config: SessionConfig;
  status: SessionState["status"];
  endedReason: SessionState["endedReason"];
  overall: number | null;
  startedAt: string;
}

export interface RequestSnapshot {
  state: SessionState;
  events: SessionEvent[];
  recovered: boolean;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export function assertUuid(value: string, field: string): void {
  if (!isUuid(value)) {
    throw new LedgerError(400, "invalid_request", `${field} must be a UUID`);
  }
}

const CLIENT_SET = new Set<string>(CLIENT_EVENT_TYPES);

export class LedgerStore {
  readonly dir: string;
  private readonly clock: Clock;

  /** The store's clock, so route-level budget math matches ledger time. */
  now(): Date {
    return this.clock.now();
  }
  private readonly logger: StoreLogger;
  private readonly cache = new Map<string, LoadedSession>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly leases = new Map<
    string,
    { clientId: string; lastContact: number }
  >();
  private readonly leaseS: number;
  private readonly recoveryPauseS: number;
  private dirSecured = false;

  constructor(options: StoreOptions = {}) {
    this.dir = resolve(options.dir ?? join(process.cwd(), "data", "sessions"));
    this.clock = options.clock ?? systemClock;
    this.logger = options.logger ?? silentLogger;
    this.leaseS = options.leaseS ?? 10;
    this.recoveryPauseS = options.recoveryPauseS ?? 30;
  }

  pathFor(sessionId: string): string {
    assertUuid(sessionId, "sessionId");
    return join(this.dir, `${sessionId}.jsonl`);
  }

  private ensureDir(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (!this.dirSecured) {
      chmodSync(this.dir, 0o700);
      this.dirSecured = true;
    }
  }

  /** Tighten a ledger written before the 0600 default. */
  private secureFile(file: string): void {
    chmodSync(file, 0o600);
  }

  private async withLock<T>(
    sessionId: string,
    fn: () => Promise<T> | T,
  ): Promise<T> {
    const previous = this.locks.get(sessionId) ?? Promise.resolve();
    const run = previous.then(() => fn());
    this.locks.set(
      sessionId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  private load(sessionId: string): LoadedSession {
    const cached = this.cache.get(sessionId);
    if (cached) return cached;
    const file = this.pathFor(sessionId);
    if (!existsSync(file)) {
      throw new LedgerError(
        404,
        "not_found",
        `Session ${sessionId} was not found`,
      );
    }
    let raw: Buffer;
    try {
      raw = readFileSync(file);
    } catch (error) {
      throw new LedgerError(
        500,
        "storage_error",
        `Cannot read session: ${(error as Error).message}`,
      );
    }
    const lines = raw.toString("utf8").split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    if (lines.length === 0) {
      throw new LedgerError(
        404,
        "not_found",
        `Session ${sessionId} has no events`,
      );
    }
    const events: SessionEvent[] = [];
    const ids = new Map<string, SessionEvent>();
    let goodBytes = 0;
    let truncateTo: number | null = null;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line === undefined) break;
      const last = i === lines.length - 1;
      try {
        const { event, upcastFrom } = parseLedgerLine(line);
        if (event.sessionId !== sessionId) {
          throw new Error(
            `sessionId ${event.sessionId} does not match ${sessionId}`,
          );
        }
        if (event.sequence !== i + 1) {
          throw new Error(
            `expected sequence ${String(i + 1)}, found ${String(event.sequence)}`,
          );
        }
        if (upcastFrom !== null) {
          this.logger.info("ledger_upcast", {
            sessionId,
            line: i + 1,
            type: event.type,
            from: upcastFrom,
            to: event.v,
          });
        }
        events.push(event);
        ids.set(event.eventId, event);
        goodBytes += Buffer.byteLength(line, "utf8") + 1;
      } catch (error) {
        if (last) {
          // Only a torn JSON tail is a crash artifact worth dropping. Valid
          // JSON that fails the envelope, schema or sequence is corruption.
          let torn = false;
          try {
            JSON.parse(line);
          } catch {
            torn = true;
          }
          if (!torn) {
            throw new LedgerError(
              500,
              "ledger_corrupt",
              `Corrupt ledger ${sessionId}.jsonl at line ${String(i + 1)}: ${(error as Error).message}`,
            );
          }
          this.logger.warn("ledger_truncated_line_dropped", {
            sessionId,
            line: i + 1,
            reason: (error as Error).message,
          });
          lines.pop();
          truncateTo = goodBytes;
          break;
        }
        throw new LedgerError(
          500,
          "ledger_corrupt",
          `Corrupt ledger ${sessionId}.jsonl at line ${String(i + 1)}: ${(error as Error).message}`,
        );
      }
    }
    if (events.length === 0) {
      throw new LedgerError(
        404,
        "not_found",
        `Session ${sessionId} has no valid events`,
      );
    }
    if (truncateTo !== null) {
      // Leave the file on a clean line boundary so the next append cannot glue
      // a new event onto the torn tail (SPEC §5 crash tolerance). Fail closed
      // if the repair cannot be written: acknowledging a later append against
      // a torn file would lose that event on the next cold load.
      try {
        truncateSync(file, truncateTo);
      } catch (error) {
        throw new LedgerError(
          500,
          "storage_error",
          `Cannot repair truncated ledger ${sessionId}.jsonl: ${(error as Error).message}`,
        );
      }
    }
    const needsNewline =
      truncateTo === null && raw.byteLength > 0 && raw.at(-1) !== 0x0a;
    const state = fold(events);
    const loaded: LoadedSession = { events, state, ids, needsNewline };
    this.cache.set(sessionId, loaded);
    return loaded;
  }

  async create(
    config: SessionConfig,
    opening: TurnDecision,
    options: { startedEventId?: string } = {},
  ): Promise<SessionState> {
    const parsed = sessionConfigSchema.safeParse(config);
    if (!parsed.success) {
      throw new LedgerError(
        400,
        "invalid_request",
        `Invalid session config: ${parsed.error.issues[0]?.path.join(".") ?? ""} ${
          parsed.error.issues[0]?.message ?? ""
        }`,
      );
    }
    this.ensureDir();
    const file = this.pathFor(config.sessionId);
    if (existsSync(file)) {
      throw new LedgerError(409, "state_conflict", "Session already exists");
    }
    const now = this.clock.now().toISOString();
    const started: SessionEvent = {
      v: CURRENT_EVENT_VERSION,
      eventId: options.startedEventId ?? randomUUID(),
      sessionId: config.sessionId,
      sequence: 1,
      serverTime: now,
      type: "session_started",
      payload: config,
    };
    try {
      writeFileSync(file, `${serializeEvent(started)}\n`, {
        flag: "wx",
        mode: 0o600,
      });
    } catch (error) {
      throw new LedgerError(
        409,
        "state_conflict",
        `Cannot create session: ${(error as Error).message}`,
      );
    }
    const loaded: LoadedSession = {
      events: [started],
      // No live `now` here: the opening append advances active time from
      // `lastEventAt`, so seeding with live time would count it twice.
      state: fold([started]),
      ids: new Map([[started.eventId, started]]),
      needsNewline: false,
    };
    this.cache.set(config.sessionId, loaded);
    await this.append(config.sessionId, {
      type: "interviewer_turn",
      payload: { decision: opening, basedOnVersion: 0, usage: { costUsd: 0 } },
      origin: "server",
    });
    return this.state(config.sessionId);
  }

  state(sessionId: string): SessionState {
    return this.load(sessionId).state;
  }

  events(sessionId: string): SessionEvent[] {
    return [...this.load(sessionId).events];
  }

  get(sessionId: string): { state: SessionState; events: SessionEvent[] } {
    const loaded = this.load(sessionId);
    return { state: loaded.state, events: [...loaded.events] };
  }

  /**
   * Lease + recovery check for every request about a session (SPEC §5).
   * Returns a snapshot; the caller may append afterwards.
   */
  async beginRequest(
    sessionId: string,
    clientId: string,
  ): Promise<RequestSnapshot> {
    assertUuid(sessionId, "sessionId");
    assertUuid(clientId, "clientId");
    return this.withLock(sessionId, () => {
      const loaded = this.load(sessionId);
      const now = this.clock.now().getTime();
      const lease = this.leases.get(sessionId);
      if (
        lease &&
        lease.clientId !== clientId &&
        now - lease.lastContact < this.leaseS * 1000
      ) {
        throw new LedgerError(
          409,
          "session_open_elsewhere",
          "Session is open in another tab",
        );
      }

      let recovered = false;
      const lastContact =
        lease?.lastContact ?? Date.parse(loaded.state.lastEventAt);
      if (
        loaded.state.status === "active" &&
        Number.isFinite(lastContact) &&
        now - lastContact > this.recoveryPauseS * 1000
      ) {
        const effectiveAt = new Date(lastContact).toISOString();
        this.appendBatchLocked(sessionId, [
          {
            type: "paused",
            payload: { reason: "recovery", effectiveAt },
            origin: "server",
          },
        ]);
        recovered = true;
      }
      this.leases.set(sessionId, { clientId, lastContact: now });
      return { state: loaded.state, events: [...loaded.events], recovered };
    });
  }

  async append(sessionId: string, input: AppendInput): Promise<SessionEvent> {
    assertUuid(sessionId, "sessionId");
    return this.withLock(sessionId, () => {
      const appended = this.appendBatchLocked(sessionId, [input])[0];
      if (!appended) {
        throw new LedgerError(500, "storage_error", "Append produced no event");
      }
      return appended;
    });
  }

  /** Append several server events atomically under one lock (all or none). */
  async appendAll(
    sessionId: string,
    inputs: readonly AppendInput[],
  ): Promise<SessionEvent[]> {
    assertUuid(sessionId, "sessionId");
    if (inputs.length === 0) return [];
    return this.withLock(sessionId, () =>
      this.appendBatchLocked(sessionId, inputs),
    );
  }

  /**
   * Run a synchronous callback with the session lock held. The callback reads
   * the current state/events and appends through the transaction, so a
   * read-compute-append sequence cannot interleave with another request.
   */
  async transaction<T>(
    sessionId: string,
    fn: (tx: LedgerTransaction) => T,
  ): Promise<T> {
    assertUuid(sessionId, "sessionId");
    return this.withLock(sessionId, () => {
      const loaded = this.load(sessionId);
      const tx: LedgerTransaction = {
        state: () => loaded.state,
        events: () => [...loaded.events],
        append: (input) => {
          const appended = this.appendBatchLocked(sessionId, [input])[0];
          if (!appended) {
            throw new LedgerError(
              500,
              "storage_error",
              "Append produced no event",
            );
          }
          return appended;
        },
      };
      return fn(tx);
    });
  }

  private appendBatchLocked(
    sessionId: string,
    inputs: readonly AppendInput[],
  ): SessionEvent[] {
    const loaded = this.load(sessionId);
    if (inputs.length === 1) {
      const only = inputs[0];
      if (!only) return [];
      const prepared = this.prepareLocked(loaded, sessionId, only);
      if (prepared.fresh) {
        this.commitFreshLocked(sessionId, loaded, [prepared.event]);
      }
      return [prepared.event];
    }
    // Validate the whole batch against a private workspace before writing any
    // line, so a rejected later event cannot leave an earlier one behind.
    const workspace: LoadedSession = {
      events: [...loaded.events],
      state: loaded.state,
      ids: new Map(loaded.ids),
      needsNewline: loaded.needsNewline,
    };
    const prepared: { event: SessionEvent; fresh: boolean }[] = [];
    for (const input of inputs) {
      const result = this.prepareLocked(workspace, sessionId, input);
      prepared.push(result);
      if (result.fresh) {
        workspace.events.push(result.event);
        workspace.ids.set(result.event.eventId, result.event);
        workspace.state = applyEvent(workspace.state, result.event);
      }
    }
    const fresh = prepared
      .filter((entry) => entry.fresh)
      .map((entry) => entry.event);
    if (fresh.length > 0) {
      this.ensureDir();
      const file = this.pathFor(sessionId);
      const body = `${workspace.needsNewline ? "\n" : ""}${fresh
        .map((event) => `${serializeEvent(event)}\n`)
        .join("")}`;
      appendFileSync(file, body, { encoding: "utf8", mode: 0o600 });
      this.secureFile(file);
      loaded.events = workspace.events;
      loaded.ids = workspace.ids;
      loaded.state = workspace.state;
      loaded.needsNewline = false;
    }
    return prepared.map((entry) => entry.event);
  }

  private commitFreshLocked(
    sessionId: string,
    loaded: LoadedSession,
    fresh: readonly SessionEvent[],
  ): void {
    this.ensureDir();
    const file = this.pathFor(sessionId);
    const body = `${loaded.needsNewline ? "\n" : ""}${fresh
      .map((event) => `${serializeEvent(event)}\n`)
      .join("")}`;
    appendFileSync(file, body, { encoding: "utf8", mode: 0o600 });
    this.secureFile(file);
    for (const event of fresh) {
      loaded.events.push(event);
      loaded.ids.set(event.eventId, event);
      loaded.state = applyEvent(loaded.state, event);
    }
    loaded.needsNewline = false;
  }

  /**
   * Validate one append against the given view and build its event without
   * touching the file. An idempotent retry returns the stored event with
   * `fresh: false`.
   */
  private prepareLocked(
    view: LoadedSession,
    sessionId: string,
    input: AppendInput,
  ): { event: SessionEvent; fresh: boolean } {
    const { state, ids } = view;
    const eventId = input.eventId ?? randomUUID();
    assertUuid(eventId, "eventId");

    if (input.origin === "client" && !CLIENT_SET.has(input.type)) {
      throw new LedgerError(
        400,
        "invalid_request",
        `${input.type} is a server-only event type`,
      );
    }

    // Idempotent retry: the same eventId and type returns the stored event and
    // writes nothing. A different type is a conflict, never a read of the
    // stored event (which could be a server event the client must not see).
    const existing = ids.get(eventId);
    if (existing) {
      if (existing.type !== input.type) {
        throw new LedgerError(
          409,
          "state_conflict",
          "eventId already belongs to a different event type",
        );
      }
      return { event: existing, fresh: false };
    }
    if (input.origin === "client" && input.type === "paused") {
      const payload = input.payload as { reason?: string };
      if (payload.reason === "recovery") {
        throw new LedgerError(
          400,
          "invalid_request",
          "recovery pauses are server-only",
        );
      }
    }
    if (input.origin === "client" && input.type === "ended") {
      const payload = input.payload as { reason?: string };
      if (payload.reason !== "candidate") {
        throw new LedgerError(
          400,
          "invalid_request",
          "a client may only end a session for the candidate",
        );
      }
    }

    if (
      input.requireStatus !== undefined &&
      state.status !== input.requireStatus
    ) {
      throw new LedgerError(
        409,
        "state_conflict",
        `Session is ${state.status}`,
      );
    }
    if (
      input.requireUninterruptedSince !== undefined &&
      view.events.some(
        (event) =>
          event.sequence > (input.requireUninterruptedSince ?? 0) &&
          (event.type === "candidate_turn" ||
            event.type === "paused" ||
            event.type === "resumed" ||
            event.type === "ended"),
      )
    ) {
      throw new LedgerError(
        409,
        "state_conflict",
        "The session moved during the decision",
      );
    }
    if (
      input.expectedVersion !== undefined &&
      input.expectedVersion !== state.version
    ) {
      throw new LedgerError(409, "version_conflict", "Version conflict", {
        currentVersion: state.version,
      });
    }

    const schema = payloadSchemas[input.type];
    const parsedPayload = schema.safeParse(input.payload);
    if (!parsedPayload.success) {
      const issue = parsedPayload.error.issues[0];
      throw new LedgerError(
        400,
        "invalid_request",
        `Invalid ${input.type} payload at ${issue?.path.join(".") ?? "(root)"}: ${
          issue?.message ?? "unknown"
        }`,
      );
    }
    if (input.type === "paused") {
      const payload = parsedPayload.data as EventPayloadMap["paused"];
      // SPEC §5: effectiveAt exists only on a server recovery pause, so a new
      // candidate pause cannot move the active-time boundary. Stored ledgers
      // written before this rule are still decoded on load.
      if (payload.reason !== "recovery" && payload.effectiveAt !== undefined) {
        throw new LedgerError(
          400,
          "invalid_request",
          "effectiveAt is only allowed on a recovery pause",
        );
      }
    }

    if (
      state.status === "ended" &&
      input.type !== "assessment_created" &&
      input.type !== "provider_event"
    ) {
      throw new LedgerError(409, "state_conflict", "Session has ended");
    }
    if (state.status === "paused") {
      if (
        input.type === "candidate_turn" ||
        input.type === "diagram_revision"
      ) {
        throw new LedgerError(409, "state_conflict", "Session is paused");
      }
      if (input.type === "paused") {
        throw new LedgerError(
          409,
          "state_conflict",
          "Session is already paused",
        );
      }
    }
    if (state.status === "active") {
      if (input.type === "resumed") {
        throw new LedgerError(409, "state_conflict", "Session is not paused");
      }
      if (input.type === "ended" && input.origin === "client") {
        // candidate end is allowed
      }
    }
    if (input.type === "diagram_revision") {
      const payload = parsedPayload.data as EventPayloadMap["diagram_revision"];
      if (payload.clientSeq <= state.latestClientSeq) {
        throw new LedgerError(
          409,
          "stale_diagram",
          "Diagram revision is stale",
          {
            latestClientSeq: state.latestClientSeq,
          },
        );
      }
    }

    const event: SessionEvent = {
      v: input.v ?? CURRENT_EVENT_VERSION,
      eventId,
      sessionId,
      sequence: state.version + 1,
      serverTime: this.clock.now().toISOString(),
      type: input.type,
      payload: parsedPayload.data,
    } as SessionEvent;
    return { event, fresh: true };
  }

  list(): SessionSummary[] {
    if (!existsSync(this.dir)) return [];
    const files = readdirSync(this.dir).filter((f) => f.endsWith(".jsonl"));
    const out: SessionSummary[] = [];
    for (const file of files) {
      const sessionId = file.replace(/\.jsonl$/, "");
      if (!isUuid(sessionId)) continue;
      try {
        const { state, events } = this.get(sessionId);
        out.push({
          sessionId,
          config: state.config,
          status: state.status,
          endedReason: state.endedReason,
          overall: state.assessment?.overall ?? null,
          startedAt: events[0]?.serverTime ?? state.lastEventAt,
        });
      } catch (error) {
        this.logger.error("ledger_list_skipped", {
          sessionId,
          reason: (error as Error).message,
        });
      }
    }
    return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  async remove(sessionId: string, clientId?: string): Promise<void> {
    assertUuid(sessionId, "sessionId");
    if (clientId !== undefined) assertUuid(clientId, "clientId");
    return this.withLock(sessionId, () => {
      const file = this.pathFor(sessionId);
      if (!existsSync(file)) {
        throw new LedgerError(404, "not_found", "Session was not found");
      }
      if (clientId !== undefined) {
        const lease = this.leases.get(sessionId);
        const now = this.clock.now().getTime();
        if (
          lease &&
          lease.clientId !== clientId &&
          now - lease.lastContact < this.leaseS * 1000
        ) {
          throw new LedgerError(
            409,
            "session_open_elsewhere",
            "Session is open in another tab",
          );
        }
      }
      unlinkSync(file);
      this.cache.delete(sessionId);
      this.leases.delete(sessionId);
    });
  }

  /** Test helper: drops the in-memory projection to simulate a restart. */
  clearCache(): void {
    this.cache.clear();
    this.leases.clear();
  }
}

export const sessionConfigShape = sessionConfigSchema;
export const ledgerErrorSchema = z.object({
  error: z.string(),
  message: z.string(),
});
