/**
 * Structured, redacting JSON logger (SPEC §11, PLAN T3).
 *
 * One JSON object per line. Any field whose key looks like a credential, and
 * any string value that starts with a known secret prefix, is replaced with
 * `[REDACTED]` at every depth. Errors are serialized to name/message/stack so
 * they stay JSON-safe.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export const LOG_LEVELS: readonly LogLevel[] = [
  "debug",
  "info",
  "warn",
  "error",
];

export const REDACTED = "[REDACTED]";

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SECRET_KEY = /key|secret|token|authorization/i;
const SECRET_INLINE = /\b(?:sk-|ek_)[A-Za-z0-9_-]{8,}\b/g;

export interface LoggerOptions {
  level?: LogLevel;
  /** Sink for complete JSON lines. Defaults to stdout. */
  write?: (line: string) => void;
}

export interface Logger {
  readonly level: LogLevel;
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

function serializeError(error: Error): Record<string, unknown> {
  return {
    name: error.name,
    message: error.message.replace(SECRET_INLINE, REDACTED),
    stack: error.stack?.replace(SECRET_INLINE, REDACTED),
  };
}

/**
 * Recursively replace credential-looking keys and secret-looking values.
 * Handles arrays, nested objects, Date, Error and circular references.
 */
export function redact(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (typeof value === "string") {
    return value.replace(SECRET_INLINE, REDACTED);
  }
  if (value instanceof Error) {
    return serializeError(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    return value.map((item) => redact(item, seen));
  }
  if (typeof value === "object" && value !== null) {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const output: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(
      value as Record<string, unknown>,
    )) {
      output[key] = SECRET_KEY.test(key) ? REDACTED : redact(nested, seen);
    }
    return output;
  }
  return value;
}

function defaultWrite(line: string): void {
  process.stdout.write(`${line}\n`);
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const level = options.level ?? "info";
  const write = options.write ?? defaultWrite;
  const threshold = LEVEL_RANK[level];

  const emit = (
    entryLevel: LogLevel,
    message: string,
    fields?: Record<string, unknown>,
  ): void => {
    if (LEVEL_RANK[entryLevel] < threshold) return;
    const safeFields =
      fields === undefined ? {} : (redact(fields) as Record<string, unknown>);
    write(
      JSON.stringify({
        time: new Date().toISOString(),
        level: entryLevel,
        msg: message,
        ...safeFields,
      }),
    );
  };

  return {
    level,
    debug: (message, fields) => {
      emit("debug", message, fields);
    },
    info: (message, fields) => {
      emit("info", message, fields);
    },
    warn: (message, fields) => {
      emit("warn", message, fields);
    },
    error: (message, fields) => {
      emit("error", message, fields);
    },
  };
}
