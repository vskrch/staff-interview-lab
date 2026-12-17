/**
 * Session export (SPEC §13): the ledger as JSON or the debrief and transcript
 * as Markdown. Pure; routes only add headers.
 */
import type { ContentBundle } from "./content";
import type {
  Assessment,
  SessionEvent,
  SessionState,
  SessionStatus,
} from "./types";

/**
 * SPEC §11: hidden card fields stay on the server until the session ends. A
 * rejected decision's raw model output can echo hidden probe or constraint
 * text, and its reasons can name a constraint hidden at this level or a card
 * leak phrase, so before the end raw is null and those reasons are generalized.
 */
export function clientVisibleEvents(
  status: SessionStatus,
  events: readonly SessionEvent[],
): SessionEvent[] {
  if (status === "ended") return [...events];
  return events.map((event) => {
    if (event.type !== "decision_rejected") return event;
    const payload = event.payload;
    return {
      ...event,
      payload: {
        ...payload,
        raw: null,
        reasons: payload.reasons.map((reason) => {
          if (reason.startsWith("constraint:level:")) return "constraint:level";
          if (reason.startsWith("leak:")) return "leak";
          return reason;
        }),
      },
    };
  });
}

export interface JsonExport {
  version: number;
  sessionId: string;
  exportedAt: string;
  events: SessionEvent[];
}

export function toJson(
  sessionId: string,
  events: readonly SessionEvent[],
  now: Date,
): JsonExport {
  return {
    version: 1,
    sessionId,
    exportedAt: now.toISOString(),
    events: [...events],
  };
}

function scoreLine(assessment: Assessment | null): string {
  if (!assessment) return "Assessment pending.";
  if (assessment.overall === null) {
    return `Not enough evidence for an overall score (${String(assessment.coveragePct)}% coverage).`;
  }
  return `${assessment.overall.toFixed(1)} / 4 at ${String(assessment.coveragePct)}% coverage.`;
}

function evidenceText(
  item: Assessment["dimensions"][number]["evidence"][number],
): string {
  if ("quote" in item) return `"${item.quote}"`;
  if ("node" in item) return `node ${item.node}`;
  return `edge ${item.edge.from} to ${item.edge.to}`;
}

function transcriptLines(events: readonly SessionEvent[]): string[] {
  const lines: string[] = [];
  for (const event of events) {
    if (event.type === "candidate_turn") {
      lines.push(`**You:** ${event.payload.text}`);
    } else if (event.type === "interviewer_turn") {
      lines.push(`**Interviewer:** ${event.payload.decision.utterance}`);
    } else if (event.type === "hint_given") {
      lines.push(`**Hint:** ${event.payload.text}`);
    }
  }
  return lines;
}

export function toMarkdown(input: {
  content: ContentBundle;
  state: SessionState;
  events: readonly SessionEvent[];
}): string {
  const { state, events } = input;
  const card = input.content.cardsById.get(state.config.cardId);
  const lines: string[] = [
    `# Debrief: ${card?.title ?? state.config.cardId}`,
    "",
    `- Level: ${state.config.level}`,
    `- Mode: ${state.config.mode}${state.config.focus ? ` (${state.config.focus})` : ""}`,
    `- Duration: ${String(state.config.durationMin)} minutes`,
    `- Status: ${state.status}${state.endedReason ? ` (${state.endedReason})` : ""}`,
    "",
    "## Overall",
    "",
    scoreLine(state.assessment),
    "",
  ];
  if (!state.assessment) {
    lines.push("", "## Transcript", "");
    lines.push(...transcriptLines(events));
    return `${lines.join("\n")}\n`;
  }
  const assessment = state.assessment;
  lines.push(`_${assessment.summary}_`, "", "## Dimensions", "");
  for (const dimension of assessment.dimensions) {
    lines.push(
      `### ${dimension.dimensionId.replaceAll("_", " ")}`,
      "",
      dimension.score === null
        ? "Not observed"
        : `${String(dimension.score)} / 4`,
      "",
      dimension.rationale,
      "",
    );
    if (dimension.evidence.length > 0) {
      lines.push("Evidence:", "");
      for (const item of dimension.evidence) {
        lines.push(`- ${evidenceText(item)}`);
      }
      lines.push("");
    }
    lines.push(`Practise: ${dimension.drill}`, "");
  }
  if (assessment.contradictions.length > 0) {
    lines.push("## Contradictions", "");
    for (const contradiction of assessment.contradictions) {
      lines.push(
        `- ${contradiction.repaired ? "Repaired" : "Unrepaired"}: ${contradiction.eventIds.join(", ")}`,
      );
    }
    lines.push("");
  }
  if (!assessment.calibrated) {
    lines.push(
      "_Practice feedback from an uncalibrated rubric. Not a hiring prediction._",
      "",
    );
  }
  lines.push("## Transcript", "", ...transcriptLines(events));
  return `${lines.join("\n")}\n`;
}
