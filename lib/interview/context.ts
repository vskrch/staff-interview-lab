/**
 * Brain context builder (SPEC §10). Pure and deterministic; no React, Next or
 * Node imports. Sections are emitted in cache-friendly order:
 *
 *   stable      interviewer prompt, <card>, <rubric>, <policy>   (system)
 *   append-only <transcript>, <ledger>, <graph>                   (first user message)
 *   volatile    <state>                                           (second user message)
 *
 * Only the volatile section changes between consecutive calls, so each call's
 * prompt starts with the previous call's prompt up to the end of <transcript>.
 * Candidate text and diagram labels appear only inside tagged user sections.
 */
import { cardForLevel, type Card, type Policy, type Rubric } from "./content";
import type {
  AssumptionRecord,
  ChatMessage,
  ContradictionRecord,
  DiagramGraph,
  DrillFocus,
  Level,
  Phase,
  SessionMode,
} from "./types";

export interface TranscriptEntry {
  eventId: string;
  speaker: "candidate" | "interviewer" | "hint";
  /** Set for hints: the hint level shown in `<hint level="n">`. */
  level?: number;
  text: string;
}

/** Ledger facts the brain sees: what the candidate assumed and what is open. */
export interface ContextLedger {
  assumptions: readonly AssumptionRecord[];
  contradictions: readonly ContradictionRecord[];
}

export interface ContextInput {
  interviewerPrompt: string;
  card: Card;
  level: Level;
  mode: SessionMode;
  focus?: DrillFocus;
  phase: Phase;
  rubric: Rubric;
  policy: Policy;
  transcript: readonly TranscriptEntry[];
  ledger: ContextLedger;
  graph: DiagramGraph | null;
  revealedConstraints: readonly string[];
  /** Accepted for call-site symmetry; never rendered, so prompts stay stable. */
  now?: Date | string;
  remainingS: number;
}

export interface ContextResult {
  system: string;
  messages: ChatMessage[];
}

const TAGS = [
  "card",
  "rubric",
  "policy",
  "transcript",
  "ledger",
  "graph",
  "state",
] as const;

const TAG_PATTERN = new RegExp(`<(/?)(${TAGS.join("|")})>`, "gi");

/** Keep user data from closing the section that contains it (SPEC §11). */
function escapeTags(text: string): string {
  return text.replace(TAG_PATTERN, "&lt;$1$2&gt;");
}

function section(tag: (typeof TAGS)[number], body: string): string {
  return `<${tag}>\n${body}\n</${tag}>`;
}

function renderCard(card: Card, level: Level): string {
  const scoped = cardForLevel(card, level);
  const lines = [
    `id: ${card.id}`,
    `title: ${escapeTags(card.title)}`,
    `level: ${level}`,
    `prompt: ${escapeTags(card.prompt)}`,
    "constraints:",
    ...scoped.constraints.map(
      (c) => `- [${c.id}] (${c.topic}) ${escapeTags(c.text)}`,
    ),
    "ambiguities:",
    ...scoped.ambiguities.map((a) => `- [${a.id}] ${escapeTags(a.text)}`),
    "probes:",
    ...scoped.probes.map(
      (p) => `- [${p.id}] (${p.phase}, ${p.topic}) ${escapeTags(p.scenario)}`,
    ),
    `leak phrases: ${card.leakPhrases.map(escapeTags).join("; ")}`,
  ];
  return lines.join("\n");
}

function renderTranscript(transcript: readonly TranscriptEntry[]): string {
  if (transcript.length === 0) return "(no turns yet)";
  return transcript
    .map((entry) =>
      entry.speaker === "hint"
        ? `[${entry.eventId}] <hint level="${String(entry.level ?? 1)}">${escapeTags(entry.text)}</hint>`
        : `[${entry.eventId}] ${entry.speaker}: ${escapeTags(entry.text)}`,
    )
    .join("\n");
}

function renderLedger(ledger: ContextLedger): string {
  const lines = ["assumptions:"];
  if (ledger.assumptions.length === 0) lines.push("- (none)");
  for (const assumption of ledger.assumptions) {
    lines.push(
      `- ${escapeTags(assumption.text)} [${assumption.eventIds.join(", ")}]`,
    );
  }
  lines.push("open contradictions:");
  const open = ledger.contradictions.filter((c) => !c.repaired);
  if (open.length === 0) lines.push("- (none)");
  for (const contradiction of open) {
    lines.push(
      `- ${escapeTags(contradiction.text)} [${contradiction.eventIds.join(", ")}]`,
    );
  }
  return lines.join("\n");
}

function renderGraph(graph: DiagramGraph | null): string {
  if (!graph) return "(no diagram revision yet)";
  const lines = ["nodes:"];
  if (graph.nodes.length === 0) lines.push("- (none)");
  for (const node of graph.nodes) {
    const label = node.label === null ? "(unlabeled)" : escapeTags(node.label);
    lines.push(`- [${node.id}] ${label}`);
  }
  lines.push("edges:");
  if (graph.edges.length === 0) lines.push("- (none)");
  for (const edge of graph.edges) {
    const label = edge.label === null ? "" : ` "${escapeTags(edge.label)}"`;
    lines.push(`- [${edge.from}] -> [${edge.to}] (${edge.direction})${label}`);
  }
  lines.push("unknowns:");
  if (graph.unknowns.length === 0) lines.push("- (none)");
  for (const unknown of graph.unknowns) {
    lines.push(
      `- (${unknown.kind}) [${unknown.id}] ${escapeTags(unknown.detail)}`,
    );
  }
  return lines.join("\n");
}

function formatRemaining(remainingS: number): string {
  const seconds = Math.max(0, Math.round(remainingS));
  return `${(seconds / 60).toFixed(1)} min (${String(seconds)} s)`;
}

function renderState(input: ContextInput): string {
  const lines = [`level: ${input.level}`, `mode: ${input.mode}`];
  if (input.focus) lines.push(`focus: ${input.focus}`);
  lines.push(`phase: ${input.phase}`);
  lines.push(`remaining: ${formatRemaining(input.remainingS)}`);
  lines.push(
    `revealed constraints: ${
      input.revealedConstraints.length === 0
        ? "(none)"
        : input.revealedConstraints.join(", ")
    }`,
  );
  return lines.join("\n");
}

export function buildContext(input: ContextInput): ContextResult {
  const system = [
    input.interviewerPrompt.trimEnd(),
    section("card", renderCard(input.card, input.level)),
    section("rubric", JSON.stringify(input.rubric, null, 2)),
    section("policy", JSON.stringify(input.policy, null, 2)),
  ].join("\n\n");

  const appendOnly = [
    section("transcript", renderTranscript(input.transcript)),
    section("ledger", renderLedger(input.ledger)),
    section("graph", renderGraph(input.graph)),
  ].join("\n\n");

  return {
    system,
    messages: [
      { role: "user", content: appendOnly },
      { role: "user", content: section("state", renderState(input)) },
    ],
  };
}
