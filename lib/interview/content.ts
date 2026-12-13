/**
 * Content loading and validation (SPEC §10). Server only.
 * Every file is parsed and zod-validated at startup; an invalid file throws with
 * the file name and the failing field path.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import {
  DRILL_FOCI,
  LEVELS,
  PHASES,
  SESSION_MODES,
  type Level,
  type Phase,
} from "./types";

export class ContentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContentError";
  }
}

const levelSchema = z.enum(LEVELS);
const phaseSchema = z.enum(PHASES);
const levelList = z.array(levelSchema).min(1);

export const hintSchema = z
  .object({
    phase: phaseSchema,
    level: z.number().int().min(1).max(3),
    text: z.string().min(1),
  })
  .strict();

export const cardSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    version: z.number().int().positive(),
    title: z.string().min(1),
    prompt: z.string().min(1),
    levels: levelList,
    constraints: z
      .array(
        z
          .object({
            id: z.string().min(1),
            topic: z.string().min(1),
            text: z.string().min(1),
            levels: levelList.optional(),
          })
          .strict(),
      )
      .min(1),
    ambiguities: z
      .array(
        z.object({ id: z.string().min(1), text: z.string().min(1) }).strict(),
      )
      .min(1),
    probes: z
      .array(
        z
          .object({
            id: z.string().min(1),
            phase: phaseSchema,
            topic: z.string().min(1),
            scenario: z.string().min(1),
            levels: levelList.optional(),
          })
          .strict(),
      )
      .min(1),
    // P1 (§16.2) adds hints; P0 cards have none (SPEC §10).
    hints: z.array(hintSchema).default([]),
    leakPhrases: z.array(z.string().min(1)).min(1),
    authorNotes: z.string(),
  })
  .strict();
export type Card = z.infer<typeof cardSchema>;

export const rubricSchema = z
  .object({
    version: z.string().min(1),
    calibrated: z.boolean(),
    minCoveragePct: z.number().int().min(0).max(100),
    scale: z.record(z.string(), z.string()),
    dimensions: z
      .array(
        z
          .object({
            id: z.string().min(1),
            name: z.string().min(1),
            weight: z.number().int().positive(),
            lookFor: z.array(z.string().min(1)).min(1),
            staffAdds: z.array(z.string().min(1)),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();
export type Rubric = z.infer<typeof rubricSchema>;

const phaseBudgetSchema = z
  .object({ id: phaseSchema, minutesAt45: z.number().positive() })
  .strict();

export const policySchema = z
  .object({
    version: z.string().min(1),
    debounceS: z.number().nonnegative(),
    silenceCheckinS: z.number().positive(),
    checkinCooldownS: z.number().nonnegative(),
    maxWords: z.number().int().positive(),
    maxQuestionMarks: z.number().int().nonnegative(),
    minQuoteWords: z.number().int().positive(),
    transitionOverrunPct: z.number().nonnegative(),
    endGraceS: z.number().nonnegative(),
    brainTimeoutS: z.number().positive(),
    leaseS: z.number().positive(),
    recoveryPauseS: z.number().positive(),
    openingSuffix: z.string().min(1),
    closingLine: z.string().min(1),
    phases: z.array(phaseBudgetSchema).min(1),
    proposalPhrases: z.array(z.string().min(1)).min(1),
    praisePhrases: z.array(z.string().min(1)).min(1),
    noMoreHintsLine: z.string().min(1),
    drill: z
      .object({
        durations: z.array(z.union([z.literal(10), z.literal(15)])).min(1),
        wrapUpMin: z.number().positive(),
        phaseFor: z.record(z.enum(DRILL_FOCI), phaseSchema),
        openings: z.record(z.enum(DRILL_FOCI), z.string().min(1)),
      })
      .strict(),
  })
  .strict();
export type Policy = z.infer<typeof policySchema>;

export const pricingSchema = z
  .object({
    version: z.string().min(1),
    evaluatorReserveUsd: z.number().nonnegative(),
    models: z.record(
      z.string().min(1),
      z
        .object({
          inputPer1M: z.number().nonnegative().optional(),
          outputPer1M: z.number().nonnegative().optional(),
          cachedInputPer1M: z.number().nonnegative().optional(),
          audioPerMin: z.number().nonnegative().optional(),
          textInputPer1M: z.number().nonnegative().optional(),
          audioOutputPer1M: z.number().nonnegative().optional(),
          shutdown: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          source: z.string().url(),
          checked: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        })
        .strict(),
    ),
  })
  .strict();
export type Pricing = z.infer<typeof pricingSchema>;

export const voiceSchema = z
  .object({
    version: z.string().min(1),
    vad: z
      .object({
        minSpeechMs: z.number().positive(),
        hangoverMs: z.number().nonnegative(),
        calibrationMs: z.number().positive(),
        thresholdMultiplier: z.number().positive(),
        minThreshold: z.number().positive(),
        maxThreshold: z.number().positive(),
      })
      .strict(),
    transcription: z.object({ keywords: z.array(z.string().min(1)) }).strict(),
    tts: z
      .object({
        voice: z.string().min(1),
        model: z.string().min(1).optional(),
      })
      .strict(),
    pushToTalk: z.object({ key: z.string().min(1) }).strict(),
  })
  .strict();
export type VoiceConfig = z.infer<typeof voiceSchema>;

export interface ContentRefRecord {
  version: string;
  hash: string;
}

export interface ContentBundle {
  root: string;
  cards: Card[];
  cardsById: Map<string, Card>;
  rubric: Rubric;
  policy: Policy;
  pricing: Pricing;
  voice: VoiceConfig;
  interviewerPrompt: string;
  evaluatorPrompt: string;
  refs: {
    interviewerPrompt: ContentRefRecord;
    evaluatorPrompt: ContentRefRecord;
    rubric: ContentRefRecord;
    policy: ContentRefRecord;
  };
  hashes: Record<string, string>;
}

export function sha256(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

function readText(root: string, rel: string): { text: string; hash: string } {
  try {
    const text = readFileSync(resolve(root, rel), "utf8");
    return { text, hash: sha256(text) };
  } catch (error) {
    throw new ContentError(
      `Cannot read content file ${rel}: ${(error as Error).message}`,
    );
  }
}

function parseJson<T>(
  root: string,
  rel: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
): { value: T; hash: string } {
  const { text, hash } = readText(root, rel);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new ContentError(
      `Invalid JSON in ${rel}: ${(error as Error).message}`,
    );
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue ? issue.path.join(".") || "(root)" : "(root)";
    throw new ContentError(
      `Invalid content in ${rel} at ${field}: ${issue?.message ?? "unknown error"}`,
    );
  }
  return { value: parsed.data, hash };
}

export const DEFAULT_CONTENT_ROOT = join(process.cwd(), "content");

export function loadContent(
  root: string = DEFAULT_CONTENT_ROOT,
): ContentBundle {
  const cardDir = resolve(root, "cards");
  let cardFiles: string[];
  try {
    cardFiles = readdirSync(cardDir)
      .filter((f) => f.endsWith(".json"))
      .sort();
  } catch (error) {
    throw new ContentError(
      `Cannot read card directory ${cardDir}: ${(error as Error).message}`,
    );
  }
  if (cardFiles.length === 0)
    throw new ContentError(`No card files in ${cardDir}`);

  const cards: Card[] = [];
  const hashes: Record<string, string> = {};
  const seen = new Set<string>();
  for (const file of cardFiles) {
    const rel = join("cards", file);
    const { value, hash } = parseJson<Card>(root, rel, cardSchema);
    if (value.id !== file.replace(/\.json$/, "")) {
      throw new ContentError(
        `Card id ${value.id} does not match its file name ${rel}`,
      );
    }
    if (seen.has(value.id))
      throw new ContentError(`Duplicate card id ${value.id}`);
    seen.add(value.id);
    cards.push(value);
    hashes[rel] = hash;
  }

  const rubric = parseJson(root, "rubric.v1.json", rubricSchema);
  const policy = parseJson(root, "policy.json", policySchema);
  const pricing = parseJson(root, "pricing.json", pricingSchema);
  const voice = parseJson(root, "voice.json", voiceSchema);
  const interviewer = readText(root, join("prompts", "interviewer.md"));
  const evaluator = readText(root, join("prompts", "evaluator.md"));

  const phaseIds = policy.value.phases.map((p) => p.id);
  if (new Set(phaseIds).size !== phaseIds.length) {
    throw new ContentError("policy.json phases must be unique");
  }
  for (const phase of PHASES) {
    if (!phaseIds.includes(phase)) {
      throw new ContentError(`policy.json is missing phase ${phase}`);
    }
  }

  return {
    root,
    cards,
    cardsById: new Map(cards.map((c) => [c.id, c])),
    rubric: rubric.value,
    policy: policy.value,
    pricing: pricing.value,
    voice: voice.value,
    interviewerPrompt: interviewer.text,
    evaluatorPrompt: evaluator.text,
    refs: {
      interviewerPrompt: { version: "interviewer.v1", hash: interviewer.hash },
      evaluatorPrompt: { version: "evaluator.v1", hash: evaluator.hash },
      rubric: { version: rubric.value.version, hash: rubric.hash },
      policy: { version: policy.value.version, hash: policy.hash },
    },
    hashes: {
      ...hashes,
      "rubric.v1.json": rubric.hash,
      "policy.json": policy.hash,
      "pricing.json": pricing.hash,
      "voice.json": voice.hash,
      "prompts/interviewer.md": interviewer.hash,
      "prompts/evaluator.md": evaluator.hash,
    },
  };
}

export interface PublicCard {
  id: string;
  title: string;
  prompt: string;
  levels: Level[];
}

export function publicCard(card: Card): PublicCard {
  return {
    id: card.id,
    title: card.title,
    prompt: card.prompt,
    levels: [...card.levels],
  };
}

export function cardForLevel(card: Card, level: Level): Card {
  return {
    ...card,
    constraints: card.constraints.filter(
      (c) => !c.levels || c.levels.includes(level),
    ),
    probes: card.probes.filter((p) => !p.levels || p.levels.includes(level)),
    levels: [...card.levels],
  };
}

export function numberSources(card: Card, level: Level): string[] {
  const levelCard = cardForLevel(card, level);
  return [
    ...levelCard.constraints.map((c) => c.text),
    ...levelCard.probes.map((p) => p.scenario),
  ];
}

export function hintsFor(
  card: Card,
  phase: Phase,
  level: number,
): string | null {
  return (
    card.hints.find((h) => h.phase === phase && h.level === level)?.text ?? null
  );
}

export function phaseBudgets(
  policy: Policy,
  durationMin: number,
): Record<Phase, number> {
  const scale = durationMin / 45;
  const out = {} as Record<Phase, number>;
  for (const p of policy.phases) out[p.id] = p.minutesAt45 * scale * 60_000;
  return out;
}

export function sessionDurations(): readonly number[] {
  return [30, 45, 60] as const;
}

export function isSessionMode(
  value: string,
): value is (typeof SESSION_MODES)[number] {
  return (SESSION_MODES as readonly string[]).includes(value);
}
