/** @jest-environment node */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadContent } from "../content";
import { pricingWarning } from "../budget";
import { dailySpend } from "../spend";
import { FakeClock, LedgerStore } from "../store";
import { openingDecision } from "../turn";

const content = loadContent();
const card = content.cardsById.get("webhook-delivery")!;

async function storeWithSpend(): Promise<{
  dir: string;
  clock: FakeClock;
  store: LedgerStore;
  cleanup: () => void;
}> {
  const dir = mkdtempSync(join(tmpdir(), "spend-"));
  const clock = new FakeClock("2026-12-12T10:00:00.000Z");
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
      level: "senior",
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
    type: "interviewer_turn",
    payload: {
      decision: {
        action: "wait",
        utterance: "",
        revealConstraintIds: [],
        evidenceEventIds: [],
        rationaleCode: "requirement_gap",
      },
      basedOnVersion: 1,
      usage: { costUsd: 0.75 },
    },
    origin: "server",
  });
  return {
    dir,
    clock,
    store,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("dailySpend", () => {
  it("sums today's usage from the ledger", async () => {
    const h = await storeWithSpend();
    try {
      expect(dailySpend(h.store, h.clock.now())).toBe(0.75);
    } finally {
      h.cleanup();
    }
  });

  it("resets at local midnight", async () => {
    const h = await storeWithSpend();
    try {
      const nextDay = new Date(h.clock.now());
      nextDay.setDate(nextDay.getDate() + 1);
      h.clock.set(nextDay);
      expect(dailySpend(h.store, h.clock.now())).toBe(0);
    } finally {
      h.cleanup();
    }
  });
});

describe("pricingWarning", () => {
  it("says nothing while prices are fresh", () => {
    expect(
      pricingWarning(content.pricing, new Date("2026-12-12T00:00:00Z")),
    ).toBeNull();
  });

  it("names the stale models after 90 days", () => {
    const warning = pricingWarning(
      content.pricing,
      new Date("2027-03-13T00:00:00Z"),
    );
    expect(warning).toContain("gpt-6.2-sol");
    expect(warning).toContain("Costs are estimates");
  });
});
