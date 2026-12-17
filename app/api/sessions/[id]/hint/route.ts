import { getRuntime } from "@/lib/api/runtime";
import {
  asRecord,
  clientIdFrom,
  failure,
  json,
  readJson,
  requireString,
  toResponse,
} from "@/lib/api/http";
import { hintsFor } from "@/lib/interview/content";

export const dynamic = "force-dynamic";

interface Params {
  params: Promise<{ id: string }>;
}

export async function POST(
  request: Request,
  context: Params,
): Promise<Response> {
  try {
    const { id } = await context.params;
    const runtime = getRuntime();
    const body = asRecord(await readJson(request));
    const eventId = requireString(body, "eventId");
    const clientId = clientIdFrom(request, body);
    await runtime.store.beginRequest(id, clientId);

    // The whole check -> compute level -> append runs under one store lock so
    // concurrent hints each advance the level and a concurrent pause cannot
    // store hint_given after the pause (SPEC §16.2).
    return await runtime.store.transaction(id, (tx) => {
      const state = tx.state();
      if (state.config.mode !== "guided") {
        return failure(
          409,
          "not_guided",
          "Hints are available only in guided mode",
        );
      }
      if (state.status === "paused") {
        return failure(409, "session_paused", "The session is paused");
      }
      if (state.status === "ended") {
        return failure(409, "session_ended", "The session has ended");
      }
      if (runtime.engine.decisionInFlight(id)) {
        return failure(
          409,
          "decision_in_flight",
          "Wait for the interviewer to finish",
        );
      }
      const existing = tx.events().find((event) => event.eventId === eventId);
      if (existing) {
        if (existing.type !== "hint_given") {
          return failure(
            409,
            "state_conflict",
            "eventId already belongs to a different event type",
          );
        }
        return json({ event: existing, stored: true });
      }
      const card = runtime.content.cardsById.get(state.config.cardId);
      if (!card) {
        return failure(500, "content_error", "The card is missing");
      }
      const nextLevel = (state.hintLevels[state.phase] ?? 0) + 1;
      const level = Math.min(4, nextLevel);
      const text =
        level > 3
          ? runtime.content.policy.noMoreHintsLine
          : (hintsFor(card, state.phase, level) ??
            runtime.content.policy.noMoreHintsLine);
      const event = tx.append({
        eventId,
        type: "hint_given",
        payload: { phase: state.phase, level, text },
        origin: "server",
      });
      return json({ event, stored: false });
    });
  } catch (error) {
    return toResponse(error);
  }
}
