import { createLogger, redact, REDACTED } from "../logger";

function capture() {
  const lines: string[] = [];
  return {
    lines,
    write: (line: string) => {
      lines.push(line);
    },
  };
}

function records(lines: string[]): Record<string, unknown>[] {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("logger", () => {
  it("writes one structured JSON line per call", () => {
    const sink = capture();
    const logger = createLogger({ level: "info", write: sink.write });

    logger.info("session started", { sessionId: "abc" });

    expect(sink.lines).toHaveLength(1);
    const [record] = records(sink.lines);
    expect(record).toMatchObject({
      level: "info",
      msg: "session started",
      sessionId: "abc",
    });
    expect(typeof record?.time).toBe("string");
    expect(new Date(String(record?.time)).toString()).not.toBe("Invalid Date");
  });

  it("redacts a key nested in an object, at any depth", () => {
    const sink = capture();
    const logger = createLogger({ write: sink.write });

    logger.info("provider call", {
      model: "decision-model",
      request: {
        headers: { Authorization: "Bearer abc123", "x-trace": "keep" },
        options: [{ nested: { apiKey: "sk-live-12345678" } }],
        secret: "plain",
        authToken: "plain",
      },
    });

    const [record] = records(sink.lines);
    const request = record?.request as {
      headers: Record<string, unknown>;
      options: [{ nested: { apiKey: unknown } }];
      secret: unknown;
      authToken: unknown;
    };

    expect(request.headers.Authorization).toBe(REDACTED);
    expect(request.headers["x-trace"]).toBe("keep");
    expect(request.options[0].nested.apiKey).toBe(REDACTED);
    expect(request.secret).toBe(REDACTED);
    expect(request.authToken).toBe(REDACTED);
    expect(record?.model).toBe("decision-model");
  });

  it("redacts values that start with sk- or ek_ under innocuous keys", () => {
    const value = redact({
      note: "sk-proj-abcdef123456",
      ephemeral: "ek_abcdef123456",
      text: "a normal value",
      list: ["sk-abcdef123456", "keep me"],
    }) as {
      note: string;
      ephemeral: string;
      text: string;
      list: [string, string];
    };

    expect(value.note).toBe(REDACTED);
    expect(value.ephemeral).toBe(REDACTED);
    expect(value.text).toBe("a normal value");
    expect(value.list).toEqual([REDACTED, "keep me"]);
  });

  it("redacts a short sk- token rather than letting the length floor skip it", () => {
    const value = redact({ note: "key sk-abc" }) as { note: string };
    expect(value.note).toBe("key [REDACTED]");
  });

  it("redacts a secret inside an Error message and stack", () => {
    const value = redact(
      new Error("provider failed: sk-proj-abcdef123456"),
    ) as { message: string; stack?: string };
    expect(value.message).toBe("provider failed: [REDACTED]");
    expect(value.stack ?? "").not.toContain("sk-proj");
  });

  it("redacts a secret embedded mid-message", () => {
    const value = redact({
      message: "Incorrect API key provided: sk-proj-abcdef123456",
    }) as { message: string };
    expect(value.message).toBe("Incorrect API key provided: [REDACTED]");
  });

  it("serializes an Error to name, message and stack", () => {
    const sink = capture();
    const logger = createLogger({ write: sink.write });
    const error = new TypeError("boom");

    logger.error("turn failed", { error });

    const [record] = records(sink.lines);
    expect(record?.error).toMatchObject({
      name: "TypeError",
      message: "boom",
      stack: expect.stringContaining("TypeError: boom"),
    });
  });

  it("handles a circular object without throwing", () => {
    const sink = capture();
    const logger = createLogger({ write: sink.write });
    const circular: Record<string, unknown> = { name: "loop" };
    circular.self = circular;

    expect(() => {
      logger.info("circular", { circular });
    }).not.toThrow();
    const [record] = records(sink.lines);
    expect(record?.circular).toEqual({ name: "loop", self: "[Circular]" });
  });

  it("filters below the configured level", () => {
    const sink = capture();
    const logger = createLogger({ level: "warn", write: sink.write });

    logger.debug("hidden");
    logger.info("hidden");
    logger.warn("kept");

    expect(records(sink.lines).map((record) => record.level)).toEqual(["warn"]);
  });

  it("defaults to the info level", () => {
    const sink = capture();
    const logger = createLogger({ write: sink.write });

    expect(logger.level).toBe("info");
    logger.debug("hidden");
    expect(sink.lines).toHaveLength(0);
  });

  it("formats dates and bigints as strings", () => {
    const value = redact({
      at: new Date("2026-12-12T00:00:00.000Z"),
      count: BigInt(7),
    }) as { at: string; count: string };

    expect(value).toEqual({ at: "2026-12-12T00:00:00.000Z", count: "7" });
  });

  it("redacts before serializing, so a secret never reaches the line", () => {
    const sink = capture();
    const logger = createLogger({ write: sink.write });

    logger.info("setup", {
      config: { OPENAI_API_KEY: "sk-live-abcdef123456" },
    });

    expect(sink.lines[0]).not.toContain("abcdef123456");
    expect(sink.lines[0]).toContain(REDACTED);
  });
});
