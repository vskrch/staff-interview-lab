/**
 * Evaluator output validation and aggregation (SPEC §8.1–§8.3).
 * Pure: every evidence item is checked against the ledger; invalid items are
 * dropped, and a score left without evidence becomes null with a flag.
 */
import { z } from "zod";
import { checkQuote, aggregate } from "./policy";
import type { Policy } from "./content";
import type { Rubric } from "./content";
import {
  type Assessment,
  type DiagramGraph,
  type DimensionResult,
  type Evidence,
  type SessionEvent,
} from "./types";

const evidenceSchema = z.union([
  z.object({ eventId: z.string(), quote: z.string() }).strict(),
  z.object({ eventId: z.string(), node: z.string() }).strict(),
  z
    .object({
      eventId: z.string(),
      edge: z.object({ from: z.string(), to: z.string() }).strict(),
    })
    .strict(),
]);

const dimensionSchema = z
  .object({
    dimensionId: z.string(),
    score: z.union([
      z.literal(0),
      z.literal(1),
      z.literal(2),
      z.literal(3),
      z.literal(4),
      z.null(),
    ]),
    evidence: z.array(evidenceSchema),
    rationale: z.string(),
    drill: z.string(),
  })
  .strict();

export const rawAssessmentSchema = z
  .object({
    dimensions: z.array(dimensionSchema),
    contradictions: z.array(
      z
        .object({ eventIds: z.array(z.string()), repaired: z.boolean() })
        .strict(),
    ),
    summary: z.string(),
  })
  .strict();
export type RawAssessment = z.infer<typeof rawAssessmentSchema>;

export class AssessmentSchemaError extends Error {
  constructor(
    message: string,
    public readonly reasons: string[],
  ) {
    super(message);
    this.name = "AssessmentSchemaError";
  }
}

function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function graphOf(event: SessionEvent): DiagramGraph | null {
  return event.type === "diagram_revision" ? event.payload.graph : null;
}

function edgeMatches(graph: DiagramGraph, from: string, to: string): boolean {
  const valueFrom = normalize(from);
  const valueTo = normalize(to);
  const labelOf = new Map(
    graph.nodes.map((node) => [node.id, normalize(node.label ?? "")]),
  );
  const names = (id: string): string[] => {
    const label = labelOf.get(id);
    return label ? [normalize(id), label] : [normalize(id)];
  };
  return graph.edges.some((edge) => {
    const fromNames = names(edge.from);
    const toNames = names(edge.to);
    const forward = fromNames.includes(valueFrom) && toNames.includes(valueTo);
    const reverse = fromNames.includes(valueTo) && toNames.includes(valueFrom);
    // Evidence is directed like the arrow: only a bidirectional or undirected
    // edge validates both orientations (SPEC §7, §8.2).
    switch (edge.direction) {
      case "forward":
        return forward;
      case "backward":
        return reverse;
      case "both":
      case "none":
        return forward || reverse;
    }
  });
}

/** Returns a rejection reason, or null when the evidence item is valid. */
export function evidenceIssue(
  evidence: Evidence,
  eventsById: Map<string, SessionEvent>,
  events: readonly SessionEvent[],
  policy: Policy,
): string | null {
  const event = eventsById.get(evidence.eventId);
  if (!event) return `unknown_event:${evidence.eventId}`;
  if ("quote" in evidence) {
    const status = checkQuote(
      {
        eventId: evidence.eventId,
        quote: evidence.quote,
        events: events.flatMap(
          (
            e,
          ): {
            eventId: string;
            sequence: number;
            speaker: "candidate" | "interviewer";
            text: string;
          }[] => {
            if (e.type === "candidate_turn") {
              return [
                {
                  eventId: e.eventId,
                  sequence: e.sequence,
                  speaker: "candidate" as const,
                  text: e.payload.text,
                },
              ];
            }
            if (e.type === "interviewer_turn") {
              return [
                {
                  eventId: e.eventId,
                  sequence: e.sequence,
                  speaker: "interviewer" as const,
                  text: e.payload.decision.utterance,
                },
              ];
            }
            return [];
          },
        ),
      },
      policy,
    );
    return status === "ok" ? null : `quote:${status}`;
  }
  const graph = graphOf(event);
  if (!graph) return `not_diagram:${evidence.eventId}`;
  if ("node" in evidence) {
    return graph.nodes.some(
      (node) => normalize(node.label ?? "") === normalize(evidence.node),
    )
      ? null
      : `node:${evidence.node}`;
  }
  return edgeMatches(graph, evidence.edge.from, evidence.edge.to)
    ? null
    : `edge:${evidence.edge.from}->${evidence.edge.to}`;
}

export interface ValidatedAssessment {
  assessment: Assessment;
  droppedCount: number;
  reasons: string[];
}

/**
 * Validate one raw evaluator output. Dimension identity errors reject the whole
 * output (the caller retries); evidence errors are dropped item by item.
 */
export function validateAssessment(input: {
  raw: unknown;
  rubric: Rubric;
  policy: Policy;
  events: readonly SessionEvent[];
  model: string;
  rubricVersion: string;
  calibrated: boolean;
  /** Drill sessions score only the focus dimension and communication. */
  expectedDimensionIds?: readonly string[];
}): ValidatedAssessment {
  const parsed = rawAssessmentSchema.safeParse(input.raw);
  if (!parsed.success) {
    throw new AssessmentSchemaError(
      "Evaluator output does not match the schema",
      parsed.error.issues.map(
        (issue) => `${issue.path.join(".")}:${issue.message}`,
      ),
    );
  }
  const raw = parsed.data;
  const expected =
    input.expectedDimensionIds ?? input.rubric.dimensions.map((d) => d.id);
  const seen = new Set<string>();
  const identityReasons: string[] = [];
  for (const dimension of raw.dimensions) {
    if (!expected.includes(dimension.dimensionId)) {
      identityReasons.push(`unknown_dimension:${dimension.dimensionId}`);
    } else if (seen.has(dimension.dimensionId)) {
      identityReasons.push(`duplicate_dimension:${dimension.dimensionId}`);
    }
    seen.add(dimension.dimensionId);
  }
  for (const id of expected) {
    if (!seen.has(id)) identityReasons.push(`missing_dimension:${id}`);
  }
  if (identityReasons.length > 0) {
    throw new AssessmentSchemaError(
      "Evaluator dimensions do not match the rubric",
      identityReasons.sort(),
    );
  }

  const eventsById = new Map(input.events.map((e) => [e.eventId, e]));
  let droppedCount = 0;
  const reasons: string[] = [];
  const dimensions: DimensionResult[] = raw.dimensions.map((dimension) => {
    const valid: Evidence[] = [];
    for (const item of dimension.evidence) {
      const issue = evidenceIssue(item, eventsById, input.events, input.policy);
      if (issue === null) valid.push(item);
      else {
        droppedCount += 1;
        reasons.push(`${dimension.dimensionId}:${issue}`);
      }
    }
    const rejectedEvidence = dimension.score !== null && valid.length === 0;
    if (rejectedEvidence) droppedCount += 0;
    return {
      dimensionId: dimension.dimensionId,
      score: rejectedEvidence ? null : dimension.score,
      evidence: valid,
      rationale: rejectedEvidence
        ? `[evidence_rejected] ${dimension.rationale}`
        : dimension.rationale,
      drill: dimension.drill,
    };
  });

  const contradictions = raw.contradictions
    .filter(
      (c) =>
        c.eventIds.length > 0 && c.eventIds.every((id) => eventsById.has(id)),
    )
    .map((c) => ({ eventIds: [...c.eventIds], repaired: c.repaired }));

  const scores: Record<string, number | null> = {};
  const weights: Record<string, number> = {};
  for (const dimension of dimensions) {
    scores[dimension.dimensionId] = dimension.score;
  }
  for (const dimension of input.rubric.dimensions) {
    if (expected.includes(dimension.id))
      weights[dimension.id] = dimension.weight;
  }
  const aggregated = aggregate(scores, weights, input.rubric.minCoveragePct);
  const coveragePct = aggregated.coveragePct;
  // A drill reports its two dimension scores only; SPEC §16.3 has no overall.
  const overall = input.expectedDimensionIds ? null : aggregated.overall;

  return {
    assessment: {
      dimensions,
      contradictions,
      summary: raw.summary,
      coveragePct,
      overall,
      droppedCount,
      rubricVersion: input.rubricVersion,
      calibrated: input.calibrated,
      model: input.model,
    },
    droppedCount,
    reasons,
  };
}
