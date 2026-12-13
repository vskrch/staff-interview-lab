/**
 * Content loading, hashing and projections (SPEC §10, PLAN T6).
 *
 * Uses the real content root for the happy path and throwaway copies for the
 * failure cases, so a corrupt fixture never touches the repo's content/.
 */
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ContentError,
  cardForLevel,
  cardSchema,
  hintsFor,
  loadContent,
  numberSources,
  phaseBudgets,
  publicCard,
  type Card,
  type ContentBundle,
} from "../content";
import { PHASES } from "../types";

const repoRoot = resolve(__dirname, "../../..");
const realRoot = join(repoRoot, "content");

/** Copy the real content tree into a fresh temp dir; return its content root. */
function withCopiedContent(run: (root: string) => void): void {
  const base = mkdtempSync(join(tmpdir(), "content-test-"));
  const root = join(base, "content");
  try {
    cpSync(realRoot, root, { recursive: true });
    run(root);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

/** Run loadContent and return the thrown error, failing if it does not throw. */
function loadError(root: string): Error {
  try {
    loadContent(root);
  } catch (error) {
    return error as Error;
  }
  throw new Error(`loadContent(${root}) was expected to throw`);
}

function editJson(
  path: string,
  edit: (value: Record<string, unknown>) => void,
) {
  const value = JSON.parse(readFileSync(path, "utf8")) as Record<
    string,
    unknown
  >;
  edit(value);
  writeFileSync(path, JSON.stringify(value, null, 2));
}

/** A small card with level-restricted constraints/probes and hints. */
const fixtureCard: Card = {
  id: "fixture-card",
  version: 1,
  title: "Fixture",
  prompt: "Design the fixture.",
  levels: ["senior", "staff"],
  constraints: [
    { id: "all-levels", topic: "scale", text: "The shared constraint." },
    {
      id: "staff-only",
      topic: "scale",
      text: "The staff constraint.",
      levels: ["staff"],
    },
  ],
  ambiguities: [{ id: "ambiguity", text: "The deliberate ambiguity." }],
  probes: [
    {
      id: "probe-all",
      phase: "deep_dive",
      topic: "scale",
      scenario: "The shared probe?",
    },
    {
      id: "probe-staff",
      phase: "deep_dive",
      topic: "scale",
      scenario: "The staff probe?",
      levels: ["staff"],
    },
  ],
  hints: [
    { phase: "requirements", level: 1, text: "Hint one." },
    { phase: "requirements", level: 2, text: "Hint two." },
    { phase: "deep_dive", level: 1, text: "Deep dive hint." },
  ],
  leakPhrases: ["fixture leak"],
  authorNotes: "Fixture notes.",
};

describe("loadContent on the real content root", () => {
  let bundle: ContentBundle;

  beforeAll(() => {
    bundle = loadContent(realRoot);
  });

  test("loads every card with an id that matches its file name", () => {
    expect(() => loadContent(realRoot)).not.toThrow();

    const files = readdirSync(join(realRoot, "cards"))
      .filter((file) => file.endsWith(".json"))
      .sort();
    const ids = bundle.cards.map((card) => card.id).sort();
    expect(ids).toEqual(files.map((file) => file.replace(/\.json$/, "")));
    expect(bundle.cardsById.size).toBe(bundle.cards.length);
    for (const card of bundle.cards) {
      expect(bundle.cardsById.get(card.id)).toBe(card);
    }
  });

  test("every ref carries a version and a sha256 hash", () => {
    for (const ref of Object.values(bundle.refs)) {
      expect(typeof ref.version).toBe("string");
      expect(ref.version.length).toBeGreaterThan(0);
      expect(ref.hash).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(bundle.refs.rubric.version).toBe(bundle.rubric.version);
    expect(bundle.refs.policy.version).toBe(bundle.policy.version);
  });

  test("hashes cover every file and are stable across loads", () => {
    const again = loadContent(realRoot);
    expect(again.hashes).toEqual(bundle.hashes);
    expect(again.refs).toEqual(bundle.refs);
    for (const hash of Object.values(bundle.hashes)) {
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
    }
    for (const file of readdirSync(join(realRoot, "cards"))) {
      if (file.endsWith(".json")) {
        expect(bundle.hashes[join("cards", file)]).toMatch(/^[0-9a-f]{64}$/);
      }
    }
    expect(bundle.hashes["policy.json"]).toBe(bundle.refs.policy.hash);
  });
});

describe("corrupted content fixtures", () => {
  test("invalid JSON names the file", () => {
    withCopiedContent((root) => {
      writeFileSync(join(root, "cards", "config-rollout.json"), '{ "id": ');
      const error = loadError(root);
      expect(error).toBeInstanceOf(ContentError);
      expect(error.message).toContain("cards/config-rollout.json");
      expect(error.message).toContain("Invalid JSON");
    });
  });

  test("a broken schema field names the file and the field", () => {
    withCopiedContent((root) => {
      const file = join(root, "cards", "usage-metering.json");
      editJson(file, (card) => {
        delete card.title;
      });
      const error = loadError(root);
      expect(error).toBeInstanceOf(ContentError);
      expect(error.message).toContain("cards/usage-metering.json");
      expect(error.message).toContain("title");
    });
  });

  test("a card id that differs from its file name fails", () => {
    withCopiedContent((root) => {
      const file = join(root, "cards", "webhook-delivery.json");
      editJson(file, (card) => {
        card.id = "not-webhook-delivery";
      });
      const error = loadError(root);
      expect(error).toBeInstanceOf(ContentError);
      expect(error.message).toContain("cards/webhook-delivery.json");
      expect(error.message).toContain("does not match");
    });
  });

  test("a duplicate phase set in policy fails", () => {
    withCopiedContent((root) => {
      const file = join(root, "policy.json");
      editJson(file, (policy) => {
        const phases = policy.phases as { id: string }[];
        phases.push({ ...phases[0]! });
      });
      const error = loadError(root);
      expect(error).toBeInstanceOf(ContentError);
      expect(error.message).toContain("policy.json");
      expect(error.message).toContain("phases");
    });
  });

  test("a missing prompt file names the file", () => {
    withCopiedContent((root) => {
      unlinkSync(join(root, "prompts", "interviewer.md"));
      const error = loadError(root);
      expect(error).toBeInstanceOf(ContentError);
      expect(error.message).toContain("prompts/interviewer.md");
    });
  });
});

describe("content hashes", () => {
  test("editing one copied card changes only that card's hash", () => {
    withCopiedContent((root) => {
      const before = loadContent(root);
      const target = join("cards", "config-rollout.json");
      editJson(join(root, target), (card) => {
        card.title = `${String(card.title)} (edited)`;
      });
      const after = loadContent(root);

      expect(after.hashes[target]).not.toBe(before.hashes[target]);
      for (const [file, hash] of Object.entries(before.hashes)) {
        if (file !== target) expect(after.hashes[file]).toBe(hash);
      }
    });
  });
});

describe("publicCard", () => {
  test("exposes exactly id, title, prompt and levels", () => {
    const bundle = loadContent(realRoot);
    const card = bundle.cards[0]!;
    const pub = publicCard(card);

    expect(Object.keys(pub).sort()).toEqual([
      "id",
      "levels",
      "prompt",
      "title",
    ]);
    expect(pub.id).toBe(card.id);
    expect(pub.title).toBe(card.title);
    expect(pub.prompt).toBe(card.prompt);
    expect(pub.levels).toEqual(card.levels);
    expect(pub.levels).not.toBe(card.levels);
  });
});

describe("level projections", () => {
  test("cardForLevel filters constraints and probes by level", () => {
    const senior = cardForLevel(fixtureCard, "senior");
    expect(senior.constraints.map((c) => c.id)).toEqual(["all-levels"]);
    expect(senior.probes.map((p) => p.id)).toEqual(["probe-all"]);

    const staff = cardForLevel(fixtureCard, "staff");
    expect(staff.constraints.map((c) => c.id)).toEqual([
      "all-levels",
      "staff-only",
    ]);
    expect(staff.probes.map((p) => p.id)).toEqual(["probe-all", "probe-staff"]);

    // The source card is not mutated.
    expect(fixtureCard.constraints).toHaveLength(2);
    expect(fixtureCard.probes).toHaveLength(2);
  });

  test("hintsFor picks the exact phase and level", () => {
    expect(hintsFor(fixtureCard, "requirements", 1)).toBe("Hint one.");
    expect(hintsFor(fixtureCard, "requirements", 2)).toBe("Hint two.");
    expect(hintsFor(fixtureCard, "requirements", 3)).toBeNull();
    expect(hintsFor(fixtureCard, "deep_dive", 1)).toBe("Deep dive hint.");
    expect(hintsFor(fixtureCard, "wrap_up", 1)).toBeNull();
  });

  test("numberSources returns the constraint and probe text for the level", () => {
    expect(numberSources(fixtureCard, "senior")).toEqual([
      "The shared constraint.",
      "The shared probe?",
    ]);
    expect(numberSources(fixtureCard, "staff")).toEqual([
      "The shared constraint.",
      "The staff constraint.",
      "The shared probe?",
      "The staff probe?",
    ]);
  });
});

describe("phaseBudgets", () => {
  const { policy } = loadContent(realRoot);

  test("45-minute budgets equal minutesAt45 in milliseconds and sum to 45 min", () => {
    const budgets = phaseBudgets(policy, 45);
    let total = 0;
    for (const phase of policy.phases) {
      expect(budgets[phase.id]).toBeCloseTo(phase.minutesAt45 * 60_000, 6);
      total += budgets[phase.id];
    }
    expect(total).toBeCloseTo(45 * 60_000, 6);
    expect(Object.keys(budgets).sort()).toEqual([...PHASES].sort());
  });

  test("30-minute budgets scale by 30/45 and sum to 30 min", () => {
    const budgets = phaseBudgets(policy, 30);
    let total = 0;
    for (const phase of policy.phases) {
      const expected = phase.minutesAt45 * (30 / 45) * 60_000;
      expect(budgets[phase.id]).toBeCloseTo(expected, 6);
      expect(budgets[phase.id]).toBeLessThan(phase.minutesAt45 * 60_000);
      total += budgets[phase.id];
    }
    expect(total).toBeCloseTo(30 * 60_000, 6);
  });
});

describe("cardSchema strictness", () => {
  test("an extra property in a card fails validation", () => {
    const raw = JSON.parse(
      readFileSync(join(realRoot, "cards", "webhook-delivery.json"), "utf8"),
    ) as Record<string, unknown>;

    const valid = cardSchema.safeParse(raw);
    expect(valid.success).toBe(true);

    const extra = cardSchema.safeParse({ ...raw, unexpectedField: true });
    expect(extra.success).toBe(false);
    if (!extra.success) {
      expect(
        extra.error.issues.some((issue) => issue.code === "unrecognized_keys"),
      ).toBe(true);
    }
  });
});
