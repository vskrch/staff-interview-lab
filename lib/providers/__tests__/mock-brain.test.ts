import type { ChatMessage } from "@/lib/interview/types";
import { createHeuristicBrain } from "../mock-brain";

const schema = { type: "object" };

function turn(id: string, text: string): string {
  return `[${id}] candidate: ${text}`;
}

async function probeWith(turns: string[]) {
  const messages: ChatMessage[] = [
    { role: "system", content: "You are an interviewer." },
    {
      role: "user",
      content: `<transcript>\n${turns.join("\n")}\n</transcript>`,
    },
  ];
  const result = await createHeuristicBrain().generateObject({
    schema,
    schemaName: "decision",
    messages,
    timeoutMs: 1_000,
  });
  return result.object as { utterance: string; evidenceEventIds: string[] };
}

describe("heuristic mock brain", () => {
  it("cycles probes so consecutive candidate turns do not repeat a question", async () => {
    const first = await probeWith([
      turn(
        "11111111-1111-4111-8111-111111111111",
        "An outbox keeps writes atomic.",
      ),
    ]);
    const second = await probeWith([
      turn(
        "11111111-1111-4111-8111-111111111111",
        "An outbox keeps writes atomic.",
      ),
      turn(
        "22222222-2222-4222-8222-222222222222",
        "Retries can duplicate delivery.",
      ),
    ]);
    expect(first.utterance).not.toBe(second.utterance);
    expect(first.evidenceEventIds).toEqual([
      "11111111-1111-4111-8111-111111111111",
    ]);
    expect(second.evidenceEventIds).toEqual([
      "22222222-2222-4222-8222-222222222222",
    ]);
  });
});
