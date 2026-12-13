/** @jest-environment node */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assessSession } from "../assessment";
import { loadContent } from "../content";
import { toJson, toMarkdown } from "../export";
import { fold } from "../fold";
import { FakeClock, LedgerStore } from "../store";
import { openingDecision } from "../turn";
import { createMockEvaluator } from "@/lib/providers/mock-evaluator";

const content = loadContent();
const card = content.cardsById.get("webhook-delivery")!;
const CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

async function session() {
  const dir = mkdtempSync(join(tmpdir(), "export-"));
  const clock = new FakeClock("2026-12-12T09:00:00.000Z");
  const store = new LedgerStore({
    dir,
    clock,
    leaseS: 10,
    recoveryPauseS: 1e9,
  });
  const sessionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const started = randomUUID();
  await store.create(
    {
      sessionId,
      cardId: card.id,
      cardVersion: card.version,
      level: "staff",
      mode: "interview",
      input: "text",
      durationMin: 45,
      content: content.refs,
    },
    openingDecision({
      prompt: card.prompt,
      policy: content.policy,
      sessionStartedEventId: started,
    }),
    { startedEventId: started },
  );
  await store.append(sessionId, {
    type: "candidate_turn",
    payload: {
      text: "I would keep the outbox in the same database.",
      source: "text",
      startedAt: clock.now().toISOString(),
      endedAt: clock.now().toISOString(),
    },
    origin: "client",
    eventId: randomUUID(),
  });
  await store.append(sessionId, {
    type: "ended",
    payload: { reason: "candidate" },
    origin: "client",
  });
  await assessSession(
    {
      content,
      store,
      evaluator: createMockEvaluator(),
      model: "gpt-6.2-sol",
    },
    sessionId,
    CLIENT,
  );
  return {
    sessionId,
    store,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("JSON export", () => {
  it("round-trips through fold to the stored state", async () => {
    const { store, sessionId, cleanup } = await session();
    try {
      const exported = toJson(sessionId, store.events(sessionId), new Date());
      expect(exported.events.map((event) => event.sequence)).toEqual(
        store.events(sessionId).map((event) => event.sequence),
      );
      expect(fold(exported.events)).toEqual(store.state(sessionId));
    } finally {
      cleanup();
    }
  });
});

describe("Markdown export", () => {
  it("contains the debrief, evidence and transcript", async () => {
    const { store, sessionId, cleanup } = await session();
    try {
      const markdown = toMarkdown({
        content,
        state: store.state(sessionId),
        events: store.events(sessionId),
      });
      expect(markdown).toContain("# Debrief: Multi-tenant webhook delivery");
      expect(markdown).toContain("## Overall");
      expect(markdown).toContain("2.0 / 4 at 100% coverage.");
      expect(markdown).toContain("## Dimensions");
      expect(markdown).toContain("## Transcript");
      expect(markdown).toContain("**You:** I would keep the outbox");
      expect(markdown).toContain(
        '"I would keep the outbox in the same database."',
      );
      expect(markdown).toContain("Not a hiring prediction.");
    } finally {
      cleanup();
    }
  });

  it("marks a sparse debrief as having no overall score", async () => {
    const { store, sessionId, cleanup } = await session();
    try {
      const markdown = toMarkdown({
        content,
        state: { ...store.state(sessionId), assessment: null },
        events: store.events(sessionId),
      });
      expect(markdown).toContain("Assessment pending.");
    } finally {
      cleanup();
    }
  });
});
