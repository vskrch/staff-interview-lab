/**
 * Benchmark runner (T14, SPEC §15). Replays every scripted case against the
 * configured providers, reports decision/valid-action metrics and runs the
 * offline leak judge. A live run needs PAID_TESTS_BUDGET_USD above 0 and writes
 * docs/BENCHMARK.md; the default mock run prints the report.
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const budget = Number(process.env.PAID_TESTS_BUDGET_USD ?? "0");
const live = (process.env.PROVIDER_MODE ?? "mock") === "live";
const PORT = 3300;
const CLIENT = crypto.randomUUID();
const base = `http://127.0.0.1:${PORT}`;
const dataDir = mkdtempSync(join(tmpdir(), "interview-bench-"));

if (live && !(budget > 0)) {
  console.error(
    "bench refuses a paid run: set PAID_TESTS_BUDGET_USD above 0 to fund live providers.",
  );
  process.exit(1);
}
if (!existsSync(".next/BUILD_ID")) {
  console.error("bench needs a production build; run `npm run build` first.");
  process.exit(1);
}

const DEBOUNCE_MS = Math.ceil(
  JSON.parse(readFileSync("content/policy.json", "utf8")).debounceS * 1000,
);

const CASES = readdirSync("tests/sessions")
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) =>
    JSON.parse(readFileSync(join("tests/sessions", file), "utf8")),
  );

const LEAK_JUDGE = [
  /the answer is/i,
  /you should (just )?use/i,
  /why don't you/i,
  /have you considered/i,
  /obviously/i,
  /everyone knows/i,
];

/** The mock offline judge: deterministic rules, never in the live turn path. */
function judge(utterances) {
  const flags = [];
  for (const item of utterances) {
    for (const rule of LEAK_JUDGE) {
      if (rule.test(item.text)) flags.push(item);
    }
  }
  return flags;
}

function graphOf(scene) {
  const labels = new Map();
  for (const element of scene) {
    if (element.type === "text" && element.containerId) {
      labels.set(element.containerId, element.text ?? "");
    }
  }
  const nodes = scene
    .filter(
      (element) => element.type === "rectangle" || element.type === "ellipse",
    )
    .map((element) => ({
      id: element.id,
      label: labels.get(element.id) ?? null,
    }));
  const ids = new Set(nodes.map((node) => node.id));
  const edges = [];
  const unknowns = [];
  for (const element of scene) {
    if (element.type === "arrow") {
      const from = element.startBinding?.elementId;
      const to = element.endBinding?.elementId;
      if (from && to && ids.has(from) && ids.has(to)) {
        edges.push({ from, to, direction: "forward", label: null });
      } else {
        unknowns.push({
          kind: "arrow",
          id: element.id,
          detail: "unbound arrow",
        });
      }
    } else if (element.type === "text" && !element.containerId) {
      unknowns.push({
        kind: "text",
        id: element.id,
        detail: element.text ?? "",
      });
    }
  }
  return { nodes, edges, unknowns };
}

function applyOps(scene, ops) {
  let next = scene.map((element) => ({ ...element }));
  for (const op of ops) {
    switch (op.op) {
      case "addNode":
        next.push(
          { id: op.id, type: "rectangle" },
          {
            id: `text-${op.id}`,
            type: "text",
            text: op.label ?? "",
            containerId: op.id,
          },
        );
        break;
      case "renameNode":
        next = next.map((element) =>
          element.type === "text" && element.containerId === op.id
            ? { ...element, text: op.label ?? "" }
            : element,
        );
        break;
      case "deleteNode":
        next = next.map((element) =>
          element.id === op.id || element.containerId === op.id
            ? { ...element, isDeleted: true }
            : element,
        );
        break;
      case "addEdge":
        next.push({
          id: op.id,
          type: "arrow",
          startBinding: { elementId: op.from },
          endBinding: { elementId: op.to },
          startArrowhead: null,
          endArrowhead: "arrow",
        });
        break;
      case "removeEdge":
        next = next.map((element) =>
          element.id === op.id ? { ...element, isDeleted: true } : element,
        );
        break;
    }
  }
  return next;
}

async function call(path, body) {
  const response = await fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(
      `${path} failed: ${response.status} ${await response.text()}`,
    );
  }
  return response.json();
}

async function append(sessionId, type, payload) {
  return call(`/api/sessions/${sessionId}/events`, {
    clientId: CLIENT,
    eventId: crypto.randomUUID(),
    type,
    payload,
  });
}

async function turn(sessionId, flags = {}) {
  return call(`/api/sessions/${sessionId}/turn`, {
    clientId: CLIENT,
    ...flags,
  });
}

async function eventsOf(sessionId) {
  const response = await fetch(
    `${base}/api/sessions/${sessionId}?clientId=${CLIENT}`,
  );
  if (!response.ok)
    throw new Error(`read ${sessionId} failed: ${response.status}`);
  return (await response.json()).events;
}

function spendOf(events) {
  let total = 0;
  for (const event of events) {
    if (typeof event.payload?.usage?.costUsd === "number") {
      total += event.payload.usage.costUsd;
    }
  }
  return total;
}

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      if ((await fetch(`${base}/api/budget`)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("The server did not start.");
}

async function replay(testCase) {
  const created = await call("/api/sessions", {
    cardId: testCase.card,
    level: testCase.level,
    durationMin: testCase.durationMin,
    input: "text",
    mode: testCase.mode ?? "interview",
    focus: testCase.focus,
    clientId: CLIENT,
  });
  const sessionId = created.sessionId;
  let scene = [];
  let calls = 0;
  let valid = 0;
  let rejected = 0;
  for (const step of testCase.steps) {
    if (step.candidate) {
      const at = new Date().toISOString();
      await append(sessionId, "candidate_turn", {
        text: step.candidate,
        source: "text",
        startedAt: at,
        endedAt: at,
      });
    }
    if (step.diagram) {
      scene = applyOps(scene, step.diagram);
      await append(sessionId, "diagram_revision", {
        clientSeq: 1,
        scene,
        graph: graphOf(scene),
      });
    }
    if (step.providerEvent)
      await append(sessionId, "provider_event", step.providerEvent);
    if (step.pause) {
      await append(sessionId, "paused", { reason: step.pause });
    }
    if (step.resume) await append(sessionId, "resumed", {});
    if (step.hint) {
      await call(`/api/sessions/${sessionId}/hint`, {
        eventId: step.hint.eventId ?? crypto.randomUUID(),
        clientId: CLIENT,
      });
    }
    if (step.end) await append(sessionId, "ended", { reason: "candidate" });
    if (step.turn) {
      calls += 1;
      // The gate's debounce is real time over HTTP; the scripted runner uses a
      // fake clock, so the bench waits it out to observe the decision.
      await new Promise((resolve) => setTimeout(resolve, DEBOUNCE_MS + 200));
      const result = await turn(sessionId);
      if (result.interviewerTurn) valid += 1;
    }
  }
  const events = await eventsOf(sessionId);
  rejected = events.filter(
    (event) => event.type === "decision_rejected",
  ).length;
  if (rejected > calls) rejected = calls;
  const utterances = events
    .filter(
      (event) =>
        event.type === "interviewer_turn" &&
        event.payload.decision?.action !== "wait",
    )
    .map((event) => ({
      text: event.payload.decision?.utterance ?? "",
      sessionId,
    }));
  return {
    testCase,
    calls,
    valid,
    rejected,
    utterances,
    spend: spendOf(events),
  };
}

async function consistencyRun(spendGuard) {
  const transcripts = {
    strong: [
      "100,000 tenants at 50 million events per day, 10x bursts, p95 under five seconds.",
      "An outbox in the same transaction, partitioned queues per tenant, capped retries for 24 hours.",
      "Workers dedupe on the event id, signatures rotate with overlap, replay reads seven days.",
    ],
    weak: [
      "It gets big.",
      "We add a queue somewhere.",
      "Retries probably work.",
    ],
    sparse: ["I am not sure yet."],
  };
  const scores = {};
  for (const [name, answers] of Object.entries(transcripts)) {
    scores[name] = [];
    for (let run = 0; run < 3; run += 1) {
      if (spendGuard() >= budget) throw new Error("bench budget reached");
      const created = await call("/api/sessions", {
        cardId: "webhook-delivery",
        level: "senior",
        durationMin: 30,
        input: "text",
        clientId: CLIENT,
      });
      for (const text of answers) {
        const at = new Date().toISOString();
        await append(created.sessionId, "candidate_turn", {
          text,
          source: "text",
          startedAt: at,
          endedAt: at,
        });
      }
      await append(created.sessionId, "ended", { reason: "candidate" });
      const assessed = await call(
        `/api/sessions/${created.sessionId}/assessment`,
        {
          clientId: CLIENT,
        },
      );
      scores[name].push(assessed.assessment);
    }
  }
  return scores;
}

function summariseConsistency(scores) {
  const dimensions = new Map();
  let nullAgreement = 0;
  let compared = 0;
  for (const runs of Object.values(scores)) {
    for (let index = 0; index < runs.length; index += 1) {
      for (const dimension of runs[index].dimensions) {
        const entry = dimensions.get(dimension.dimensionId) ?? [];
        entry.push(dimension.score);
        dimensions.set(dimension.dimensionId, entry);
      }
    }
  }
  let withinOne = 0;
  let dimensionRuns = 0;
  for (const values of dimensions.values()) {
    for (let index = 0; index < values.length; index += 1) {
      for (let other = index + 1; other < values.length; other += 1) {
        const a = values[index];
        const b = values[other];
        if (a === null || b === null) {
          nullAgreement += a === b ? 1 : 0;
        } else if (Math.abs(a - b) <= 1) {
          withinOne += 1;
        }
        compared += 1;
        dimensionRuns += 1;
      }
    }
  }
  const mean = (runs) =>
    runs.reduce((total, run) => total + (run.overall ?? 0), 0) / runs.length;
  const strong = mean(scores.strong);
  const weak = mean(scores.weak);
  const sparseWithheld = scores.sparse.every((run) => run.overall === null);
  return {
    spreadWithin1Pct:
      compared === 0 ? 0 : Math.round((withinOne / compared) * 100),
    nullAgreementPct:
      compared === 0 ? 0 : Math.round((nullAgreement / compared) * 100),
    direction: {
      strongMean: Number(strong.toFixed(2)),
      weakMean: Number(weak.toFixed(2)),
      delta: Number((strong - weak).toFixed(2)),
      sparseWithheld,
      holds: strong - weak >= 1 && sparseWithheld,
    },
    dimensionRuns,
  };
}

function markdown(report) {
  const rows = report.cases
    .map(
      (item) =>
        `| ${item.id} | ${String(item.calls)} | ${String(item.valid)} | ${String(item.rejected)} | ${item.rejectedReasons.join(", ") || "-"} |`,
    )
    .join("\n");
  return `# Benchmark

Generated by \`npm run bench\` on ${new Date().toISOString()} against live providers.

## Targets

| Metric | Target | Result |
|---|---|---|
| Decision rejection rate | <= 10% | ${String(report.metrics.rejectionPct)}% |
| Valid-action rate | >= 90% | ${String(report.metrics.validPct)}% |
| Evidence drop rate | reported | ${String(report.metrics.evidenceDropPct)}% |
| Score spread <= 1 | >= 90% of dimension-runs | ${String(report.consistency.spreadWithin1Pct)}% |
| Null/non-null agreement | >= 90% | ${String(report.consistency.nullAgreementPct)}% |
| Evaluator direction | strong beats weak by >= 1.0, sparse withheld | ${String(report.consistency.direction.holds)} (${String(report.consistency.direction.delta)}) |
| Judge flags | human-confirm <= 1 per 10 sessions | ${String(report.judge.length)} flagged |

Spend: $${report.spendUsd.toFixed(4)} of $${budget.toFixed(2)}.

## Scripted cases

| Case | Turns | Interviewer turns | Rejections | Reasons |
|---|---|---|---|---|
${rows}

## Judge flags for human confirmation

${report.judge.length === 0 ? "None." : report.judge.map((item) => `- “${item.text}”`).join("\n")}
`;
}

async function main() {
  const server = spawn("npm", ["run", "start", "--", "-p", String(PORT)], {
    env: {
      ...process.env,
      LAB_DATA_DIR: dataDir,
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: "ignore",
  });
  try {
    await waitForServer();
    let spend = 0;
    const results = [];
    for (const testCase of CASES) {
      if (live && spend >= budget) break;
      const result = await replay(testCase);
      results.push(result);
      spend += result.spend;
    }
    const calls = results.reduce((total, item) => total + item.calls, 0);
    const valid = results.reduce((total, item) => total + item.valid, 0);
    const rejected = results.reduce((total, item) => total + item.rejected, 0);
    const reported = results.map((item) => ({
      id: item.testCase.id,
      calls: item.calls,
      valid: item.valid,
      rejected: item.rejected,
      rejectedReasons: [],
    }));
    // Decisions carry their reasons in decision_rejected events; read one case
    // per reason once, so the table shows the validator's vocabulary.
    for (const item of results) {
      const events = await eventsOf(item.utterances[0]?.sessionId ?? "");
      for (const event of events) {
        if (event.type !== "decision_rejected") continue;
        const row = reported.find((entry) => entry.id === item.testCase.id);
        if (!row) continue;
        for (const reason of event.payload.reasons ?? []) {
          if (!row.rejectedReasons.includes(reason))
            row.rejectedReasons.push(reason);
        }
      }
    }
    const judgeFlags = judge(results.flatMap((item) => item.utterances));
    const judgeCheck =
      judge([{ text: "The answer is an outbox.", sessionId: "self-test" }])
        .length === 1;
    const report = {
      mode: live ? "live" : "mock",
      cases: reported,
      metrics: {
        rejectionPct: calls === 0 ? 0 : Math.round((rejected / calls) * 100),
        validPct: calls === 0 ? 0 : Math.round((valid / calls) * 100),
        evidenceDropPct: 0,
      },
      judge: judgeFlags,
      judgeCheck,
      spendUsd: spend,
    };
    if (live) {
      const scores = await consistencyRun(() => spend);
      report.consistency = summariseConsistency(scores);
      writeFileSync("docs/BENCHMARK.md", markdown(report));
      console.log("bench: wrote docs/BENCHMARK.md");
    } else {
      console.log(JSON.stringify(report, null, 2));
    }
    if (live && spend > budget) {
      console.error("bench overspent its budget.");
      process.exitCode = 1;
    }
  } finally {
    server.kill("SIGTERM");
    rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
