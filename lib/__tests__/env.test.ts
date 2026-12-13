import { readFileSync } from "node:fs";
import { join } from "node:path";

import { loadEnv } from "../env";

const LIVE_ENV = {
  PROVIDER_MODE: "live",
  OPENAI_API_KEY: "unit-test-key",
  DECISION_MODEL: "decision-test",
  EVALUATOR_MODEL: "evaluator-test",
} as const;

function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw error;
  }
  throw new Error("expected loadEnv to throw");
}

describe("loadEnv", () => {
  it("parses a complete live environment and applies the SPEC §12 defaults", () => {
    const env = loadEnv({ ...LIVE_ENV });

    expect(env.PROVIDER_MODE).toBe("live");
    expect(env.OPENAI_API_KEY).toBe("unit-test-key");
    expect(env.DECISION_MODEL).toBe("decision-test");
    expect(env.EVALUATOR_MODEL).toBe("evaluator-test");
    expect(env.TRANSCRIBE_MODEL).toBe("gpt-live-transcribe");
    expect(env.TTS_MODEL).toBe("gpt-4o-mini-tts");
    expect(env.SESSION_BUDGET_USD).toBe(3);
    expect(env.DAILY_BUDGET_USD).toBe(10);
    expect(env.PAID_TESTS_BUDGET_USD).toBe(0);
  });

  it("defaults PROVIDER_MODE to live", () => {
    const env = loadEnv({ ...LIVE_ENV, PROVIDER_MODE: undefined });
    expect(env.PROVIDER_MODE).toBe("live");
  });

  it("coerces numeric fields and accepts a 0 paid-test budget", () => {
    const env = loadEnv({
      ...LIVE_ENV,
      SESSION_BUDGET_USD: "4.5",
      DAILY_BUDGET_USD: "20",
      PAID_TESTS_BUDGET_USD: "0",
    });

    expect(env.SESSION_BUDGET_USD).toBe(4.5);
    expect(env.DAILY_BUDGET_USD).toBe(20);
    expect(env.PAID_TESTS_BUDGET_USD).toBe(0);
  });

  it("succeeds in mock mode with no key and no model IDs", () => {
    const env = loadEnv({ PROVIDER_MODE: "mock" });

    expect(env.PROVIDER_MODE).toBe("mock");
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.DECISION_MODEL).toBeUndefined();
    expect(env.EVALUATOR_MODEL).toBeUndefined();
    expect(env.SESSION_BUDGET_USD).toBe(3);
  });

  it("treats an empty value in mock mode as unset", () => {
    const env = loadEnv({
      PROVIDER_MODE: "mock",
      OPENAI_API_KEY: "",
      DECISION_MODEL: "   ",
    });

    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.DECISION_MODEL).toBeUndefined();
  });

  it("fails in live mode without a key, naming both fixes", () => {
    const message = messageOf(() =>
      loadEnv({
        PROVIDER_MODE: "live",
        DECISION_MODEL: "decision-test",
        EVALUATOR_MODEL: "evaluator-test",
      }),
    );

    expect(message).toMatch(/OPENAI_API_KEY/);
    expect(message).toMatch(/set OPENAI_API_KEY in \.env\.local/i);
    expect(message).toContain("set PROVIDER_MODE=mock");
  });

  it("names DECISION_MODEL when live mode lacks it", () => {
    const message = messageOf(() =>
      loadEnv({ ...LIVE_ENV, DECISION_MODEL: undefined }),
    );
    expect(message).toMatch(/DECISION_MODEL/);
  });

  it("names EVALUATOR_MODEL when live mode lacks it", () => {
    const message = messageOf(() =>
      loadEnv({ ...LIVE_ENV, EVALUATOR_MODEL: undefined }),
    );
    expect(message).toMatch(/EVALUATOR_MODEL/);
  });

  it("names an invalid PROVIDER_MODE", () => {
    const message = messageOf(() =>
      loadEnv({ ...LIVE_ENV, PROVIDER_MODE: "otherwise" }),
    );
    expect(message).toMatch(/PROVIDER_MODE/);
  });

  it.each([
    ["SESSION_BUDGET_USD", "abc", /SESSION_BUDGET_USD/],
    ["SESSION_BUDGET_USD", "0", /SESSION_BUDGET_USD/],
    ["SESSION_BUDGET_USD", "-2", /SESSION_BUDGET_USD/],
    ["DAILY_BUDGET_USD", "lots", /DAILY_BUDGET_USD/],
    ["DAILY_BUDGET_USD", "0", /DAILY_BUDGET_USD/],
    ["PAID_TESTS_BUDGET_USD", "-1", /PAID_TESTS_BUDGET_USD/],
  ])("names %s when it is %p", (name, value, expected) => {
    const message = messageOf(() => loadEnv({ ...LIVE_ENV, [name]: value }));
    expect(message).toMatch(expected);
  });

  it("names an empty TRANSCRIBE_MODEL, and an invalid TTS_MODEL", () => {
    expect(
      messageOf(() => loadEnv({ ...LIVE_ENV, TRANSCRIBE_MODEL: "" })),
    ).toMatch(/TRANSCRIBE_MODEL/);
    expect(messageOf(() => loadEnv({ ...LIVE_ENV, TTS_MODEL: " " }))).toMatch(
      /TTS_MODEL/,
    );
  });

  it("lists every invalid variable at once", () => {
    const message = messageOf(() =>
      loadEnv({
        PROVIDER_MODE: "live",
        SESSION_BUDGET_USD: "0",
        DAILY_BUDGET_USD: "0",
      }),
    );

    expect(message).toMatch(/OPENAI_API_KEY/);
    expect(message).toMatch(/DECISION_MODEL/);
    expect(message).toMatch(/EVALUATOR_MODEL/);
    expect(message).toMatch(/SESSION_BUDGET_USD/);
    expect(message).toMatch(/DAILY_BUDGET_USD/);
  });

  it("never echoes a secret value in an error", () => {
    const message = messageOf(() =>
      loadEnv({ ...LIVE_ENV, SESSION_BUDGET_USD: "0" }),
    );
    expect(message).not.toContain("unit-test-key");
  });

  it("ignores unrelated environment variables", () => {
    const env = loadEnv({ ...LIVE_ENV, UNRELATED: "value" });
    expect(env).not.toHaveProperty("UNRELATED");
  });
});

describe("T3 package scripts", () => {
  const pkg = JSON.parse(
    readFileSync(join(process.cwd(), "package.json"), "utf8"),
  ) as { scripts: Record<string, string> };

  it.each(["dev", "start"])("%s binds 127.0.0.1", (script) => {
    expect(pkg.scripts[script]).toMatch(/-H\s+127\.0\.0\.1\b/);
  });

  it("every next script disables telemetry (SPEC §11)", () => {
    for (const script of ["dev", "build", "start"]) {
      expect(pkg.scripts[script]).toContain("NEXT_TELEMETRY_DISABLED=1");
    }
  });
});

describe(".env.example", () => {
  const text = readFileSync(join(process.cwd(), ".env.example"), "utf8");
  const lines = text.split("\n");

  const values = new Map<string, string>();
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index === -1) continue;
    values.set(trimmed.slice(0, index), trimmed.slice(index + 1));
  }

  it.each([
    "PROVIDER_MODE",
    "OPENAI_API_KEY",
    "DECISION_MODEL",
    "EVALUATOR_MODEL",
    "TRANSCRIBE_MODEL",
    "TTS_MODEL",
    "SESSION_BUDGET_USD",
    "DAILY_BUDGET_USD",
    "PAID_TESTS_BUDGET_USD",
  ])("lists %s", (name) => {
    expect(values.has(name)).toBe(true);
  });

  it("documents the mock-safe default and holds no real key or public key path", () => {
    expect(values.get("PROVIDER_MODE")).toBe("mock");
    expect(values.get("OPENAI_API_KEY")).toBe("");
    expect(text).not.toMatch(/NEXT_PUBLIC_OPENAI/);
    expect(text).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/);
    expect(text).toMatch(/#[^\n]*(key|budget|mode)/i);
  });

  it("loads as-is in mock mode", () => {
    const env = loadEnv(Object.fromEntries(values));
    expect(env.PROVIDER_MODE).toBe("mock");
  });
});
