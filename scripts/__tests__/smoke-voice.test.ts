import { spawn, spawnSync } from "node:child_process";

function smoke(env: Record<string, string>) {
  return spawnSync(process.execPath, ["scripts/smoke-voice.mjs"], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env, OPENAI_API_KEY: "", ...env },
  });
}

describe("smoke:voice", () => {
  it("refuses before any network call when the paid budget is 0", () => {
    const result = smoke({ PAID_TESTS_BUDGET_USD: "0" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("PAID_TESTS_BUDGET_USD");
    expect(result.stdout).not.toContain("http");
  });

  it("refuses without an API key once the budget is funded", () => {
    const result = smoke({ PAID_TESTS_BUDGET_USD: "5" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("OPENAI_API_KEY");
  });

  it("refuses before spending when its port is already in use", async () => {
    const holder = spawn(
      process.execPath,
      [
        "-e",
        "require('node:http').createServer((q,s)=>{s.writeHead(200,{'content-type':'application/json'});s.end('{}')}).listen(3200,'127.0.0.1',()=>console.log('ready'))",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        holder.once("error", reject);
        holder.stdout.on("data", (chunk: Buffer) => {
          if (String(chunk).includes("ready")) resolve();
        });
        holder.once("exit", (code) => {
          reject(new Error(`helper server exited early: ${String(code)}`));
        });
      });
      const result = smoke({
        PAID_TESTS_BUDGET_USD: "5",
        OPENAI_API_KEY: "sk-test-not-used",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/port 3200/i);
    } finally {
      holder.kill("SIGTERM");
    }
  });
});

describe("bench", () => {
  it("refuses a live run with a zero paid budget before any network call", () => {
    const result = spawnSync(process.execPath, ["scripts/bench.mjs"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        PROVIDER_MODE: "live",
        PAID_TESTS_BUDGET_USD: "0",
      },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("PAID_TESTS_BUDGET_USD");
    expect(result.stdout).not.toContain("http");
  });
});
