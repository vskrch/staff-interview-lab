"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Activity,
  ArrowUpRight,
  Clock3,
  Download,
  History,
  Quote,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  deleteSession,
  fetchBudget,
  fetchSession,
  getClientId,
  runAssessment,
  type AssessmentView,
  type LedgerEvent,
  type SessionView,
} from "@/lib/client/api";
import { Whiteboard } from "@/app/interview/[id]/whiteboard";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function transcriptOf(events: LedgerEvent[]) {
  return events.flatMap((event) => {
    if (event.type === "candidate_turn") {
      return [
        { id: event.eventId, who: "You", text: textOf(event.payload.text) },
      ];
    }
    if (event.type === "interviewer_turn") {
      const decision = event.payload.decision as
        { utterance?: string } | undefined;
      const text = textOf(decision?.utterance);
      // A silent `wait` decision is stored with an empty utterance.
      if (text.trim() === "") return [];
      return [
        {
          id: event.eventId,
          who: "Interviewer",
          text,
        },
      ];
    }
    if (event.type === "hint_given") {
      return [
        { id: event.eventId, who: "Hint", text: textOf(event.payload.text) },
      ];
    }
    return [];
  });
}

function ScoreBar({ score }: { score: number | null }) {
  return (
    <div
      className="flex gap-1"
      role="img"
      aria-label={
        score === null ? "Not observed" : `Score ${String(score)} of 4`
      }
    >
      {[1, 2, 3, 4].map((step) => (
        <span
          key={step}
          className={`h-1.5 w-7 rounded-full ${
            score !== null && step <= score ? "bg-primary" : "bg-border"
          }`}
        />
      ))}
    </div>
  );
}

const FOCUS_DIMENSIONS = [
  "sizing",
  "api_data",
  "reliability",
  "tradeoffs",
] as const;
type FocusDimension = (typeof FOCUS_DIMENSIONS)[number];

function focusLabel(id: FocusDimension): string {
  switch (id) {
    case "sizing":
      return "Capacity";
    case "api_data":
      return "API and data";
    case "reliability":
      return "Reliability";
    case "tradeoffs":
      return "Trade-offs";
  }
}

function ScoreCard({
  assessment,
  sessionId,
  events,
  hintCount,
  mode,
  focus,
  cardId,
}: {
  assessment: AssessmentView;
  sessionId: string;
  events: { eventId: string; sequence: number }[];
  hintCount: number;
  mode: string;
  focus?: string;
  cardId: string;
}) {
  const drill = mode === "drill" && focus ? focus.replaceAll("_", " ") : null;
  const drillFocus =
    mode === "drill" &&
    focus !== undefined &&
    (FOCUS_DIMENSIONS as readonly string[]).includes(focus)
      ? (focus as FocusDimension)
      : null;
  const drillHref = (id: FocusDimension): string =>
    `/?mode=drill&focus=${id}&card=${encodeURIComponent(cardId)}&durationMin=10`;
  let recommendation: {
    label: string;
    reason: string;
    href: string;
  } | null = null;
  if (drill && drillFocus) {
    recommendation = {
      label: "Repeat this drill",
      reason: `Run the ${focusLabel(drillFocus).toLowerCase()} drill on this card again and compare the score.`,
      href: drillHref(drillFocus),
    };
  } else if (!drill) {
    const observed = FOCUS_DIMENSIONS.flatMap((id) => {
      const dimension = assessment.dimensions.find(
        (item) => item.dimensionId === id,
      );
      return dimension && dimension.score !== null
        ? [{ id, score: dimension.score }]
        : [];
    });
    const weakest = observed.reduce<{
      id: (typeof FOCUS_DIMENSIONS)[number];
      score: number;
    } | null>(
      (best, item) => (best === null || item.score < best.score ? item : best),
      null,
    );
    if (weakest && weakest.score < 4) {
      recommendation = {
        label: `Start ${focusLabel(weakest.id)} drill`,
        reason: `Lowest observed drill area: ${focusLabel(weakest.id)} (${String(weakest.score)} / 4). A 10-minute focused drill targets it.`,
        href: drillHref(weakest.id),
      };
    }
  }
  const replayHref = (eventId: string): string => {
    const event = events.find((candidate) => candidate.eventId === eventId);
    return event
      ? `/sessions/${sessionId}/replay?at=${String(event.sequence)}`
      : `#event-${eventId}`;
  };
  const replayClass =
    "group flex gap-2.5 rounded-lg border border-border/70 bg-background/40 p-3 text-sm leading-6 text-foreground/80 transition-colors hover:border-primary/40 hover:text-foreground";
  const replayLabel = (
    <span className="ml-2 inline-block font-mono text-[11px] uppercase not-italic tracking-[0.14em] text-muted-foreground">
      open in replay
    </span>
  );
  return (
    <div className="flex flex-col gap-10">
      <section className="grid gap-8 pb-10 lg:grid-cols-[1.35fr_1fr] lg:gap-14">
        <div>
          {drill ? (
            <h2 className="font-display mb-4 text-3xl">
              Drill: {drill} and communication
            </h2>
          ) : null}
          <p className="label">
            {drill ? "Focus drill" : "Overall assessment"}
          </p>
          <div className="mt-4 flex items-end gap-3">
            <p className="font-display text-[clamp(4rem,10vw,6.5rem)] leading-none">
              {drill
                ? "02"
                : assessment.overall === null
                  ? "—"
                  : assessment.overall.toFixed(1)}
            </p>
            <p className="mb-2 font-mono text-xs uppercase tracking-[0.16em] text-muted-foreground">
              {drill
                ? "scores"
                : assessment.overall === null
                  ? "no overall"
                  : `${assessment.overall.toFixed(1)} / 4 at ${String(assessment.coveragePct)}% coverage`}
            </p>
          </div>
          <p className="mt-6 max-w-xl text-base leading-7 text-foreground/80">
            {drill
              ? `A focused pass on ${drill} and communication. The drill scores only those two dimensions, so there is no overall score.`
              : assessment.overall === null
                ? `Not enough evidence for an overall score (${String(assessment.coveragePct)}% coverage). The dimension notes below show what was and was not observed.`
                : assessment.summary}
          </p>
          {recommendation ? (
            <div className="mt-7 flex flex-wrap items-center gap-3 rounded-xl border border-primary/25 bg-primary/[0.05] p-4">
              <div className="min-w-0 flex-1">
                <p className="label">Next practice</p>
                <p className="mt-1 text-sm leading-6 text-foreground/80">
                  {recommendation.reason}
                </p>
              </div>
              <Button asChild size="sm">
                <Link href={recommendation.href}>
                  {recommendation.label}
                  <ArrowUpRight aria-hidden="true" className="size-3.5" />
                </Link>
              </Button>
            </div>
          ) : null}
        </div>

        <div className="flex flex-col justify-between gap-6 border-t border-border pt-6 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
          <dl className="grid grid-cols-2 gap-5">
            <div>
              <dt className="label">Coverage</dt>
              <dd className="mt-1 font-mono text-2xl tabular-nums">
                {String(assessment.coveragePct)}%
              </dd>
            </div>
            <div>
              <dt className="label">Hints</dt>
              <dd className="mt-1 font-mono text-2xl tabular-nums">
                {String(hintCount)}
              </dd>
              {mode === "guided" ? (
                <dd className="mt-1 text-[11px] text-muted-foreground">
                  Guided session: {String(hintCount)} hints.
                </dd>
              ) : null}
            </div>
            <div>
              <dt className="label">Rubric</dt>
              <dd className="mt-1 font-mono text-sm">
                {assessment.rubricVersion}
              </dd>
            </div>
            <div>
              <dt className="label">Calibration</dt>
              <dd className="mt-1 font-mono text-sm">
                {assessment.calibrated ? "Calibrated" : "Uncalibrated"}
              </dd>
            </div>
          </dl>
          {assessment.calibrated ? null : (
            <p className="rounded-xl border border-chart-2/25 bg-chart-2/[0.06] p-3 text-xs leading-relaxed text-chart-2">
              Practice feedback from an uncalibrated rubric. Not a hiring
              prediction.
            </p>
          )}
        </div>
      </section>

      <section aria-label="Dimension scores" className="flex flex-col">
        <h2 className="sr-only">Dimension scores</h2>
        <div className="grid gap-3 border-b border-border pb-3 md:grid-cols-[minmax(0,1fr)_150px]">
          <p className="label">Dimension</p>
          <p className="label md:text-right">Score</p>
        </div>
        {assessment.dimensions.map((dimension, index) => (
          <article
            key={dimension.dimensionId}
            className="grid gap-4 border-b border-border py-7 md:grid-cols-[minmax(0,1fr)_150px] md:gap-8"
          >
            <div className="flex gap-4">
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {String(index + 1).padStart(2, "0")}
              </span>
              <div className="min-w-0">
                <h3 className="font-display text-2xl capitalize">
                  {dimension.dimensionId.replaceAll("_", " ")}
                </h3>
                <p className="mt-2 max-w-2xl text-sm leading-6 text-foreground/70">
                  {dimension.rationale}
                </p>
                {dimension.evidence.length > 0 ? (
                  <ul className="mt-4 flex flex-col gap-2">
                    {dimension.evidence.map((item, evidenceIndex) => (
                      <li
                        key={`${dimension.dimensionId}-${String(evidenceIndex)}`}
                      >
                        {item.quote !== undefined ? (
                          <a
                            className={`${replayClass} italic`}
                            href={replayHref(item.eventId)}
                          >
                            <Quote
                              aria-hidden="true"
                              className="mt-1 size-3.5 shrink-0 text-muted-foreground group-hover:text-primary"
                            />
                            <span>
                              &ldquo;{item.quote}&rdquo;
                              {replayLabel}
                            </span>
                          </a>
                        ) : item.node !== undefined ? (
                          <a
                            className={replayClass}
                            href={replayHref(item.eventId)}
                          >
                            <span className="text-muted-foreground">
                              diagram node {item.node}
                              {replayLabel}
                            </span>
                          </a>
                        ) : item.edge !== undefined ? (
                          <a
                            className={replayClass}
                            href={replayHref(item.eventId)}
                          >
                            <span className="text-muted-foreground">
                              diagram edge {item.edge.from} to {item.edge.to}
                              {replayLabel}
                            </span>
                          </a>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <p className="mt-4 text-xs leading-6 text-muted-foreground">
                  <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-chart-2">
                    Practise
                  </span>{" "}
                  {dimension.drill}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 md:flex-col md:items-end md:gap-2">
              <p className="font-mono text-lg tabular-nums">
                {dimension.score === null
                  ? "—"
                  : `${String(dimension.score)} / 4`}
              </p>
              <ScoreBar score={dimension.score} />
            </div>
          </article>
        ))}
      </section>

      {assessment.contradictions.length > 0 ? (
        <section aria-label="Contradictions">
          <p className="label">Contradictions</p>
          <ul className="mt-3 flex flex-col gap-2">
            {assessment.contradictions.map((item, index) => (
              <li
                key={String(index)}
                className="flex flex-wrap items-center gap-3 border-b border-border py-3 text-sm"
              >
                <Badge variant={item.repaired ? "default" : "destructive"}>
                  {item.repaired ? "Repaired" : "Unrepaired"}
                </Badge>
                <span className="text-muted-foreground">
                  {item.eventIds.join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function percentile(values: number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(fraction * sorted.length) - 1),
  );
  return sorted[index] ?? 0;
}

interface LatencyStage {
  key: string;
  label: string;
}

const LATENCY_STAGES: LatencyStage[] = [
  { key: "speechStoppedToTranscriptMs", label: "speech to transcript" },
  { key: "transcriptToDecisionMs", label: "transcript to decision" },
  { key: "decisionToAudioMs", label: "decision to audio" },
  { key: "totalMs", label: "total" },
];

function latencyDetails(
  events: { type: string; payload: Record<string, unknown> }[],
): Record<string, number>[] {
  const out: Record<string, number>[] = [];
  for (const event of events) {
    if (event.type !== "provider_event" || event.payload.kind !== "latency") {
      continue;
    }
    const detail = event.payload.detail as Record<string, unknown> | undefined;
    if (!detail || detail.stage !== "voiceTurn") continue;
    const numbers: Record<string, number> = {};
    for (const stage of LATENCY_STAGES) {
      const value = detail[stage.key];
      if (typeof value === "number") numbers[stage.key] = value;
    }
    out.push(numbers);
  }
  return out;
}

export function DebriefClient({
  sessionId,
  hangoverMs,
}: {
  sessionId: string;
  hangoverMs: number;
}) {
  const router = useRouter();
  const [view, setView] = useState<SessionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [stalePrices, setStalePrices] = useState<
    { model: string; checked: string; ageDays: number }[]
  >([]);
  const autoRan = useRef(false);
  const [clientId, setClientId] = useState("");

  useEffect(() => {
    setClientId(getClientId());
  }, []);

  const load = useCallback(async () => {
    try {
      setView(await fetchSession(sessionId));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Cannot load the session",
      );
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    fetchBudget()
      .then((result) => {
        setStalePrices(result.stalePrices);
      })
      .catch(() => {
        setStalePrices([]);
      });
  }, []);

  // SPEC §8.1: the assessment runs once the session has ended. A failure
  // leaves the "Assessment pending" card with its Retry button.
  useEffect(() => {
    if (autoRan.current || !view) return;
    if (view.state.status !== "ended" || view.state.assessment) return;
    autoRan.current = true;
    void retryAssessment();
    // retryAssessment only depends on the session id.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one automatic run
  }, [view]);

  async function remove() {
    setPending(true);
    try {
      await deleteSession(sessionId);
      router.push("/sessions");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete");
      setPending(false);
    }
  }

  async function retryAssessment() {
    setPending(true);
    try {
      const result = await runAssessment(sessionId);
      setView((current) =>
        current
          ? {
              ...current,
              state: { ...current.state, assessment: result.assessment },
            }
          : current,
      );
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "The assessment could not run",
      );
    } finally {
      setPending(false);
    }
  }

  if (view === null) {
    return (
      <main className="mx-auto max-w-3xl px-6 py-12">
        <p
          role={error ? "alert" : "status"}
          className={error ? "text-sm text-destructive" : "text-sm"}
        >
          {error ?? "Loading the debrief..."}
        </p>
      </main>
    );
  }

  const transcript = transcriptOf(view.events);
  const assessment = view.state.assessment;
  const latencies = latencyDetails(view.events);

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col px-5 pb-20 sm:px-8 lg:px-10">
      <header className="sticky top-0 z-20 -mx-5 mb-10 flex flex-wrap items-center gap-3 border-b border-border bg-background/85 px-5 py-3 backdrop-blur-xl sm:-mx-8 sm:px-8 lg:-mx-10 lg:px-10">
        <Link
          href="/"
          className="font-mono text-[11px] font-semibold uppercase tracking-[0.2em] text-foreground/80 transition-colors hover:text-primary"
        >
          Staff Interview Lab
        </Link>
        <span className="hidden h-4 w-px bg-border sm:block" />
        <h1 className="font-display text-xl">Debrief</h1>
        <Badge variant="secondary">{view.state.status}</Badge>
        {view.state.status === "ended" && view.state.endedReason ? (
          <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">
            ended: {view.state.endedReason}
          </span>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <a
            className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            href={`/api/sessions/${sessionId}/export?format=json&clientId=${clientId}`}
            download
          >
            <Download aria-hidden="true" className="size-3.5" />
            Export JSON
          </a>
          <a
            className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            href={`/api/sessions/${sessionId}/export?format=md&clientId=${clientId}`}
            download
          >
            <Download aria-hidden="true" className="size-3.5" />
            Export Markdown
          </a>
          <Link
            className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            href="/sessions"
          >
            <History aria-hidden="true" className="size-3.5" />
            All sessions
          </Link>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 aria-hidden="true" />
                Delete
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete this session?</AlertDialogTitle>
                <AlertDialogDescription>
                  The transcript, diagram and debrief are removed from this
                  machine. This cannot be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep it</AlertDialogCancel>
                <AlertDialogAction onClick={() => void remove()}>
                  Delete session
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </header>

      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label">
            {view.state.config.cardId.replaceAll("-", " ")}
          </p>
          <p className="mt-2 font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
            {view.state.config.level} · {view.state.config.mode} ·{" "}
            {view.state.config.durationMin} min
          </p>
        </div>
        <p className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
          <Clock3 aria-hidden="true" className="size-3.5" />
          {new Date(view.events[0]?.serverTime ?? Date.now()).toLocaleString()}
        </p>
      </div>

      {error ? (
        <p role="alert" className="mb-6 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {assessment ? (
        <ScoreCard
          assessment={assessment}
          sessionId={sessionId}
          events={view.events}
          hintCount={view.state.hintCount}
          mode={view.state.config.mode}
          focus={view.state.config.focus}
          cardId={view.state.config.cardId}
        />
      ) : (
        <div className="surface flex flex-col items-start gap-3 p-6">
          <p className="label">Debrief</p>
          <h2 className="font-display text-3xl">Assessment pending</h2>
          <p className="max-w-lg text-sm text-muted-foreground">
            The debrief runs once the session has ended. Retry if it failed.
          </p>
          <Button onClick={() => void retryAssessment()} disabled={pending}>
            {pending ? "Assessing..." : "Retry"}
          </Button>
        </div>
      )}

      {view.state.latestScene ? (
        <section aria-label="Final diagram" className="mt-16">
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-3">
            <h2 className="font-display text-3xl">Final diagram</h2>
            <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
              {view.state.graph?.nodes.length ?? 0} nodes ·{" "}
              {view.state.graph?.edges.length ?? 0} edges
            </p>
          </div>
          <div
            aria-hidden="true"
            className="mt-5 h-96 overflow-hidden rounded-xl border border-border bg-[#10120c]"
          >
            <Whiteboard
              initialScene={view.state.latestScene}
              initialClientSeq={view.state.latestClientSeq}
              onRevision={() => undefined}
              readOnly
            />
          </div>
          {view.state.graph ? (
            <div className="mt-4 grid gap-x-8 gap-y-2 text-xs text-muted-foreground sm:grid-cols-2">
              <p>
                {view.state.graph.nodes
                  .map((node) => node.label ?? "unlabelled")
                  .join(" · ")}
              </p>
              <p>
                {view.state.graph.edges
                  .map((edge) => `${edge.from} → ${edge.to}`)
                  .join(" · ")}
              </p>
            </div>
          ) : null}
        </section>
      ) : null}

      <section aria-label="Diagnostics" className="mt-16">
        <div className="flex items-center gap-2 border-b border-border pb-3">
          <Activity aria-hidden="true" className="size-4 text-primary" />
          <h2 className="font-display text-3xl">Diagnostics</h2>
        </div>
        <dl className="mt-5 grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <dt className="label">Spend</dt>
            <dd className="mt-1 font-mono text-lg">
              ${view.state.spendUsd.toFixed(4)}
            </dd>
          </div>
          <div>
            <dt className="label">Rejections</dt>
            <dd className="mt-1 font-mono text-lg">
              {
                view.events.filter(
                  (event) => event.type === "decision_rejected",
                ).length
              }
            </dd>
          </div>
          <div>
            <dt className="label">Reconnects</dt>
            <dd className="mt-1 font-mono text-lg">
              {
                view.events.filter(
                  (event) =>
                    event.type === "provider_event" &&
                    event.payload.kind === "reconnect",
                ).length
              }
            </dd>
          </div>
          <div>
            <dt className="label">Fallbacks</dt>
            <dd className="mt-1 font-mono text-lg">
              {
                view.events.filter(
                  (event) =>
                    event.type === "provider_event" &&
                    event.payload.kind === "fallback_to_text",
                ).length
              }
            </dd>
          </div>
          <div>
            <dt className="label">Interruptions</dt>
            <dd className="mt-1 font-mono text-lg">
              {
                view.events.filter(
                  (event) =>
                    event.type === "provider_event" &&
                    event.payload.kind === "interrupted",
                ).length
              }
            </dd>
          </div>
        </dl>
        <p className="mt-4 text-xs text-muted-foreground">
          VAD hangover: {hangoverMs} ms between the end of speech and the
          transcript commit.
        </p>
        {latencies.length === 0 ? (
          <p className="mt-5 text-xs text-muted-foreground">
            No voice turns measured in this session.
          </p>
        ) : (
          <ul className="mt-5 flex flex-col gap-1 text-xs text-muted-foreground">
            {LATENCY_STAGES.map((stage) => {
              const values = latencies
                .map((entry) => entry[stage.key])
                .filter((value): value is number => value !== undefined);
              if (values.length === 0) return null;
              return (
                <li key={stage.key}>
                  {stage.label}: p50 {Math.round(percentile(values, 0.5))} ms,
                  p95 {Math.round(percentile(values, 0.95))} ms over{" "}
                  {values.length} turns.
                </li>
              );
            })}
          </ul>
        )}
        {stalePrices.length > 0 ? (
          <p role="status" className="mt-4 text-xs text-chart-2">
            Price data is stale (checked {stalePrices[0]?.checked},{" "}
            {stalePrices[0]?.ageDays} days ago). Costs are estimates.
          </p>
        ) : null}
      </section>

      <section aria-label="Transcript" className="mt-16">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <h2 className="font-display text-3xl">Transcript</h2>
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
            {transcript.length} entries
          </p>
        </div>
        <div className="mt-6 flex flex-col gap-6">
          {transcript.map((entry) => (
            <article
              key={entry.id}
              id={`event-${entry.id}`}
              className="grid gap-2 sm:grid-cols-[110px_minmax(0,1fr)] sm:gap-6"
            >
              <p className="label pt-1">{entry.who}</p>
              <p className="whitespace-pre-wrap text-sm leading-7 text-foreground/85">
                {entry.text}
              </p>
            </article>
          ))}
        </div>
      </section>

      <footer className="mt-16 flex items-center justify-between border-t border-border pt-5">
        <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
          Staff Interview Lab · local session
        </p>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline"
        >
          Start another
          <ArrowUpRight aria-hidden="true" className="size-3.5" />
        </Link>
      </footer>
    </main>
  );
}
