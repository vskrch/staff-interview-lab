/**
 * Provider capability declarations (SPEC §3, T15). Every implementation states
 * what it can do; the release report's matrix is generated from this list, so a
 * new provider cannot ship without declaring its limits.
 */
export interface ProviderCapability {
  implementation: string;
  role: "brain" | "ears" | "mouth";
  mode: "live" | "mock";
  models: string[];
  network: boolean;
  input: "text" | "audio";
  output: "text" | "audio";
  notes: string;
}

export const PROVIDER_CAPABILITIES: ProviderCapability[] = [
  {
    implementation: "openai-text",
    role: "brain",
    mode: "live",
    models: ["DECISION_MODEL", "EVALUATOR_MODEL"],
    network: true,
    input: "text",
    output: "text",
    notes:
      "Structured JSON via the Responses API; a missing model names its env var (TD-4).",
  },
  {
    implementation: "heuristic",
    role: "brain",
    mode: "mock",
    models: [],
    network: false,
    input: "text",
    output: "text",
    notes:
      "Deterministic mock brain; honest about uncertainty; supports [fail-brain].",
  },
  {
    implementation: "mock-evaluator",
    role: "brain",
    mode: "mock",
    models: [],
    network: false,
    input: "text",
    output: "text",
    notes: "Deterministic rubric scores for tests; supports [fail-assessor].",
  },
  {
    implementation: "openai-transcription",
    role: "ears",
    mode: "live",
    models: ["TRANSCRIBE_MODEL"],
    network: true,
    input: "audio",
    output: "text",
    notes: "Ephemeral client secret; WebRTC; client energy VAD (TD-5, TD-14).",
  },
  {
    implementation: "mock-ears",
    role: "ears",
    mode: "mock",
    models: [],
    network: false,
    input: "audio",
    output: "text",
    notes: "Push-to-talk returns a fixed phrase; one turn per hold.",
  },
  {
    implementation: "openai-tts",
    role: "mouth",
    mode: "live",
    models: ["TTS_MODEL (gpt-4o-mini-tts default; shuts down 2027-01-06)"],
    network: true,
    input: "text",
    output: "audio",
    notes: "Server-proxied PCM, streamed; no long-lived key in the browser.",
  },
  {
    implementation: "mock-speech",
    role: "mouth",
    mode: "mock",
    models: [],
    network: false,
    input: "text",
    output: "audio",
    notes: "Deterministic 440 Hz PCM sized from the utterance; nothing stored.",
  },
];

/** Markdown table used by docs/RELEASE_REPORT.md. */
export function capabilityMatrix(): string {
  const rows = PROVIDER_CAPABILITIES.map(
    (item) =>
      `| ${item.implementation} | ${item.role} | ${item.mode} | ${item.input} → ${item.output} | ${item.models.join(", ") || "—"} | ${item.network ? "yes" : "no"} | ${item.notes} |`,
  ).join("\n");
  return `| Implementation | Role | Mode | Flow | Models (env or ID) | Network | Notes |
|---|---|---|---|---|---|---|
${rows}`;
}
