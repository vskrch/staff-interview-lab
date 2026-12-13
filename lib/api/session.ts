/** Session creation and projections shared by the API routes (SPEC §5, §13). */
import { randomUUID } from "node:crypto";
import type { ContentBundle } from "@/lib/interview/content";
import { publicCard, type PublicCard } from "@/lib/interview/content";
import type {
  DrillFocus,
  InputMode,
  Level,
  SessionConfig,
  SessionMode,
} from "@/lib/interview/types";
import { DRILL_FOCI, LEVELS, SESSION_MODES } from "@/lib/interview/types";
import { ApiError } from "./http";

export interface CreateSessionInput {
  cardId: unknown;
  level: unknown;
  durationMin: unknown;
  input: unknown;
  mode: unknown;
  focus: unknown;
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
  fallback?: T,
): T {
  if (value === undefined && fallback !== undefined) return fallback;
  if (
    typeof value !== "string" ||
    !(allowed as readonly string[]).includes(value)
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      `${field} must be one of ${allowed.join(", ")}`,
    );
  }
  return value as T;
}

export interface ParsedSession {
  config: SessionConfig;
  card: PublicCard;
}

/** Validate a `POST /api/sessions` body and build the stored config. */
export function parseSessionInput(
  content: ContentBundle,
  body: CreateSessionInput,
): ParsedSession {
  if (typeof body.cardId !== "string" || body.cardId.trim() === "") {
    throw new ApiError(400, "invalid_request", "cardId is required");
  }
  const card = content.cardsById.get(body.cardId);
  if (!card) {
    throw new ApiError(400, "invalid_request", `Unknown cardId ${body.cardId}`);
  }
  const level = oneOf<Level>(body.level, LEVELS, "level", "senior");
  if (!card.levels.includes(level)) {
    throw new ApiError(
      400,
      "invalid_request",
      `Card ${card.id} does not support ${level}`,
    );
  }

  const mode = oneOf<SessionMode>(
    body.mode,
    SESSION_MODES,
    "mode",
    "interview",
  );
  const input = oneOf<InputMode>(
    body.input,
    ["text", "voice"] as const,
    "input",
    "text",
  );

  let focus: DrillFocus | undefined;
  if (mode === "drill") {
    focus = oneOf<DrillFocus>(body.focus, DRILL_FOCI, "focus");
  } else if (body.focus !== undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      "focus is only allowed in drill mode",
    );
  }

  const allowedDurations: readonly number[] =
    mode === "drill" ? content.policy.drill.durations : [30, 45, 60];
  const durationMin =
    body.durationMin === undefined ? 45 : Number(body.durationMin);
  if (!allowedDurations.includes(durationMin)) {
    throw new ApiError(
      400,
      "invalid_request",
      `durationMin must be one of ${allowedDurations.join(", ")}`,
    );
  }

  const config: SessionConfig = {
    sessionId: randomUUID(),
    cardId: card.id,
    cardVersion: card.version,
    level,
    mode,
    ...(focus ? { focus } : {}),
    input,
    durationMin,
    content: content.refs,
  };
  return { config, card: publicCard(card) };
}

export function cardTitle(content: ContentBundle, cardId: string): string {
  return content.cardsById.get(cardId)?.title ?? cardId;
}
