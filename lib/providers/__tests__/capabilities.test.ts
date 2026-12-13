/** @jest-environment node */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PROVIDER_CAPABILITIES, capabilityMatrix } from "../capabilities";

describe("provider capability matrix", () => {
  const matrix = capabilityMatrix();

  it("declares every implementation including mocks", () => {
    const names = PROVIDER_CAPABILITIES.map((item) => item.implementation);
    expect(names).toEqual(
      expect.arrayContaining([
        "openai-text",
        "heuristic",
        "mock-evaluator",
        "openai-transcription",
        "mock-ears",
        "openai-tts",
        "mock-speech",
      ]),
    );
    expect(names).toHaveLength(new Set(names).size);
  });

  it("never marks a mock implementation as using the network", () => {
    for (const item of PROVIDER_CAPABILITIES) {
      if (item.mode === "mock") expect(item.network).toBe(false);
      if (item.mode === "live") expect(item.models.length).toBeGreaterThan(0);
    }
  });

  it("is embedded verbatim in the release report", () => {
    const report = readFileSync(
      join(process.cwd(), "docs/RELEASE_REPORT.md"),
      "utf8",
    );
    expect(report).toContain(matrix);
  });
});
