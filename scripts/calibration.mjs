#!/usr/bin/env node
/**
 * Gate H4 calibration kit (PLAN T20).
 *
 *   node scripts/calibration.mjs kit <sessionIds…> [--data DIR] [--out DIR]
 *   node scripts/calibration.mjs compare <scores.json> [--data DIR]
 *
 * `kit` writes a blind transcript, final diagram and rubric scoring sheet per
 * session. It never writes the evaluator's scores or rationale.
 * `compare` reports, per dimension, the evaluator's difference from the median
 * human score and whether null/non-null agreement holds.
 *
 * Human scores file: { "<sessionId>": [ { "<dimensionId>": 0..4 | null }, … ] }.
 * Exit 1 on bad usage or unreadable files.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const rubric = JSON.parse(
  readFileSync(join(repoRoot, "content", "rubric.v1.json"), "utf8"),
);

function fail(message) {
  process.stderr.write(`calibration: ${message}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length === 0) fail("usage: calibration.mjs kit|compare …");
const command = args.shift();
const options = {
  data: process.env.LAB_DATA_DIR ?? join(repoRoot, "data", "sessions"),
};
const positional = [];
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--data") {
    options.data = args[++index] ?? fail("--data needs a directory");
  } else if (arg === "--out") {
    options.out = args[++index] ?? fail("--out needs a directory");
  } else {
    positional.push(arg);
  }
}

function readEvents(sessionId) {
  const file = join(options.data, `${sessionId}.jsonl`);
  if (!existsSync(file)) fail(`no session file ${file}`);
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  return lines.map((line, index) => {
    try {
      return JSON.parse(line);
    } catch (error) {
      return fail(`${file}:${index + 1}: ${error.message}`);
    }
  });
}

function transcriptLines(events) {
  const lines = [];
  let graph = null;
  for (const event of events) {
    const payload = event.payload ?? {};
    if (event.type === "candidate_turn") {
      lines.push(`**Candidate:** ${payload.text}`);
    } else if (event.type === "interviewer_turn") {
      const decision = payload.decision ?? {};
      lines.push(`**Interviewer (${decision.action}):** ${decision.utterance}`);
    } else if (event.type === "hint_given") {
      lines.push(`**Hint (level ${payload.level}):** ${payload.text}`);
    } else if (event.type === "diagram_revision") {
      graph = payload.graph ?? null;
    }
  }
  return { lines, graph };
}

function graphLines(graph) {
  if (!graph) return ["(no diagram revision)"];
  const lines = ["Nodes:"];
  for (const node of graph.nodes ?? []) {
    lines.push(`- ${node.id}: ${node.label ?? "(unlabeled)"}`);
  }
  lines.push("Edges:");
  for (const edge of graph.edges ?? []) {
    lines.push(`- ${edge.from} -> ${edge.to} (${edge.direction})`);
  }
  lines.push("Unknowns:");
  for (const unknown of graph.unknowns ?? []) {
    lines.push(`- ${unknown.kind} ${unknown.id}: ${unknown.detail}`);
  }
  return lines;
}

function kit(sessionIds) {
  if (sessionIds.length === 0) fail("kit needs at least one session id");
  const out = resolve(options.out ?? join(repoRoot, "calibration"));
  mkdirSync(out, { recursive: true });
  const template = {};
  for (const sessionId of sessionIds) {
    const events = readEvents(sessionId);
    const started = events.find((event) => event.type === "session_started");
    const config = started?.payload ?? {};
    const { lines, graph } = transcriptLines(events);
    const body = [
      `# Calibration session ${sessionId}`,
      "",
      `Card: ${config.cardId ?? "unknown"} · Level: ${config.level ?? "unknown"} · Mode: ${config.mode ?? "interview"} · Duration: ${config.durationMin ?? "?"} min`,
      "",
      "Do not read the app's debrief before scoring. Score each dimension from the transcript and diagram only.",
      "",
      "## Transcript",
      "",
      ...lines,
      "",
      "## Final diagram",
      "",
      ...graphLines(graph),
      "",
      "## Scoring sheet",
      "",
      "| Dimension | Weight | Score (0–4 or blank) | Notes |",
      "|---|---|---|---|",
      ...rubric.dimensions.map(
        (dimension) =>
          `| ${dimension.id} (${dimension.name}) | ${dimension.weight} | | |`,
      ),
      "",
    ];
    writeFileSync(join(out, `${sessionId}.md`), `${body.join("\n")}\n`);

    template[sessionId] = [
      Object.fromEntries(rubric.dimensions.map((d) => [d.id, null])),
    ];
  }
  writeFileSync(
    join(out, "scores.template.json"),
    `${JSON.stringify(template, null, 2)}\n`,
  );
  process.stdout.write(
    `calibration: wrote ${sessionIds.length} session kit(s) to ${out}\n`,
  );
}

function median(values) {
  const numbers = values.filter((value) => typeof value === "number");
  if (numbers.length === 0) return null;
  numbers.sort((a, b) => a - b);
  const middle = Math.floor(numbers.length / 2);
  return numbers.length % 2 === 1
    ? numbers[middle]
    : (numbers[middle - 1] + numbers[middle]) / 2;
}

function evaluatorScores(sessionId) {
  const events = readEvents(sessionId);
  const created = [...events]
    .reverse()
    .find((event) => event.type === "assessment_created");
  const scores = {};
  for (const dimension of created?.payload?.assessment?.dimensions ?? []) {
    scores[dimension.dimensionId] = dimension.score ?? null;
  }
  return scores;
}

function format(value) {
  if (value === null || value === undefined) return "null";
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function compare(scoresFile) {
  if (!scoresFile) fail("compare needs a scores JSON file");
  let scores;
  try {
    scores = JSON.parse(readFileSync(scoresFile, "utf8"));
  } catch (error) {
    fail(`${scoresFile}: ${error.message}`);
  }
  if (typeof scores !== "object" || scores === null || Array.isArray(scores)) {
    fail("scores JSON must map session ids to rater arrays");
  }
  const rows = [];
  for (const dimension of rubric.dimensions) {
    const sessionRows = Object.entries(scores).map(([sessionId, raters]) => {
      const list = Array.isArray(raters) ? raters : [raters];
      const human = median(list.map((rater) => rater?.[dimension.id] ?? null));
      const evaluator = evaluatorScores(sessionId)[dimension.id] ?? null;
      const agreement =
        (human === null) === (evaluator === null) ? "agree" : "mismatch";
      const difference =
        human === null || evaluator === null ? null : evaluator - human;
      return { sessionId, human, evaluator, difference, agreement };
    });
    const differences = sessionRows
      .map((row) => row.difference)
      .filter((value) => value !== null);
    rows.push({
      dimension: dimension.id,
      sessions: sessionRows,
      meanDifference:
        differences.length === 0
          ? null
          : differences.reduce((a, b) => a + b, 0) / differences.length,
      mismatches: sessionRows.filter((row) => row.agreement === "mismatch")
        .length,
    });
  }
  const lines = [
    "dimension            session                                human  evaluator  difference  nulls",
  ];
  for (const row of rows) {
    for (const session of row.sessions) {
      lines.push(
        `${row.dimension.padEnd(20)} ${session.sessionId.padEnd(36)} ${format(session.human).padStart(6)} ${format(session.evaluator).padStart(10)} ${format(session.difference).padStart(11)}  ${session.agreement}`,
      );
    }
  }
  lines.push("");
  for (const row of rows) {
    lines.push(
      `${row.dimension}: mean difference ${format(row.meanDifference)}, null mismatches ${row.mismatches}`,
    );
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

if (command === "kit") kit(positional);
else if (command === "compare") compare(positional[0]);
else fail(`unknown command ${command}`);
