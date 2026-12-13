"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  deleteSession,
  fetchBudget,
  fetchSession,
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
      return [
        {
          id: event.eventId,
          who: "Interviewer",
          text: textOf(decision?.utterance),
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

function ScoreCard({
  assessment,
  sessionId,
  events,
  hintCount,
  mode,
  focus,
}: {
  assessment: AssessmentView;
  sessionId: string;
  events: { eventId: string; sequence: number }[];
  hintCount: number;
  mode: string;
  focus?: string;
}) {
  const drill = mode === "drill" && focus ? focus.replaceAll("_", " ") : null;
  return (
    <div className="flex flex-col gap-4">
      <Card className="p-4">
        <h2 className="text-lg font-semibold">
          {drill
            ? `Drill: ${drill} and communication`
            : assessment.overall === null
              ? `Not enough evidence for an overall score (${String(assessment.coveragePct)}% coverage)`
              : `${assessment.overall.toFixed(1)} / 4 at ${String(assessment.coveragePct)}% coverage`}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {assessment.summary}
        </p>
        {hintCount > 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">
            Guided session: {hintCount} hints.
          </p>
        ) : null}
        {assessment.calibrated ? null : (
          <p className="mt-2 rounded-md border border-amber-500/40 bg-amber-50 p-2 text-sm">
            Practice feedback from an uncalibrated rubric. Not a hiring
            prediction.
          </p>
        )}
      </Card>

      <div className="grid gap-3 md:grid-cols-2">
        {assessment.dimensions.map((dimension) => (
          <Card key={dimension.dimensionId} className="p-4">
            <h3 className="font-medium">
              {dimension.dimensionId.replaceAll("_", " ")}
            </h3>
            <p className="text-sm">
              {dimension.score === null
                ? "Not observed"
                : `${String(dimension.score)} / 4`}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {dimension.rationale}
            </p>
            {dimension.evidence.length > 0 ? (
              <ul className="mt-2 list-disc pl-5 text-sm">
                {dimension.evidence.map((item, index) => (
                  <li key={`${dimension.dimensionId}-${String(index)}`}>
                    {item.quote !== undefined ? (
                      <a
                        className="underline"
                        href={
                          events.some((event) => event.eventId === item.eventId)
                            ? `/sessions/${sessionId}/replay?at=${String(
                                events.find(
                                  (event) => event.eventId === item.eventId,
                                )?.sequence ?? 1,
                              )}`
                            : `#event-${item.eventId}`
                        }
                      >
                        &ldquo;{item.quote}&rdquo;
                      </a>
                    ) : item.node !== undefined ? (
                      <>node {item.node}</>
                    ) : item.edge !== undefined ? (
                      <>
                        edge {item.edge.from} to {item.edge.to}
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="mt-2 text-sm font-medium">
              Practise: {dimension.drill}
            </p>
          </Card>
        ))}
      </div>

      {assessment.contradictions.length > 0 ? (
        <Card className="p-4">
          <h3 className="font-medium">Contradictions</h3>
          <ul className="mt-2 list-disc pl-5 text-sm">
            {assessment.contradictions.map((item, index) => (
              <li key={String(index)}>
                {item.repaired ? "Repaired" : "Unrepaired"}:{" "}
                {item.eventIds.join(", ")}
              </li>
            ))}
          </ul>
        </Card>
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
    <main className="mx-auto flex max-w-4xl flex-col gap-6 px-6 py-10">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">Debrief</h1>
        <Badge variant="secondary">{view.state.status}</Badge>
        {view.state.status === "ended" && view.state.endedReason ? (
          <span className="text-sm text-muted-foreground">
            Ended: {view.state.endedReason}
          </span>
        ) : null}
        <a
          className="ml-auto text-sm underline"
          href={`/api/sessions/${sessionId}/export?format=json`}
          download
        >
          Export JSON
        </a>
        <a
          className="text-sm underline"
          href={`/api/sessions/${sessionId}/export?format=md`}
          download
        >
          Export Markdown
        </a>
        <Link className="text-sm underline" href="/sessions">
          All sessions
        </Link>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="destructive" size="sm" disabled={pending}>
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
      </header>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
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
        />
      ) : (
        <Card className="p-4">
          <h2 className="font-medium">Assessment pending</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            The debrief runs once the session has ended. Retry if it failed.
          </p>
          <Button
            className="mt-3"
            onClick={() => void retryAssessment()}
            disabled={pending}
          >
            {pending ? "Assessing..." : "Retry"}
          </Button>
        </Card>
      )}

      {view.state.latestScene ? (
        <section aria-label="Final diagram" className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">Final diagram</h2>
          <div
            aria-hidden="true"
            className="h-80 overflow-hidden rounded-md border"
          >
            <Whiteboard
              initialScene={view.state.latestScene}
              initialClientSeq={view.state.latestClientSeq}
              onRevision={() => undefined}
              readOnly
            />
          </div>
          {view.state.graph ? (
            <ul className="text-sm">
              {view.state.graph.nodes.map((node) => (
                <li key={node.id}>node: {node.label ?? "unlabelled"}</li>
              ))}
              {view.state.graph.edges.map((edge) => (
                <li key={`${edge.from}-${edge.to}`}>
                  edge: {edge.from} to {edge.to}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      <section aria-label="Diagnostics" className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">Diagnostics</h2>
        <p className="text-sm text-muted-foreground">
          Spend: ${view.state.spendUsd.toFixed(4)}. Rejections:{" "}
          {
            view.events.filter((event) => event.type === "decision_rejected")
              .length
          }
          . Reconnects:{" "}
          {
            view.events.filter(
              (event) =>
                event.type === "provider_event" &&
                event.payload.kind === "reconnect",
            ).length
          }
          . Fallbacks:{" "}
          {
            view.events.filter(
              (event) =>
                event.type === "provider_event" &&
                event.payload.kind === "fallback_to_text",
            ).length
          }
          . Interruptions:{" "}
          {
            view.events.filter(
              (event) =>
                event.type === "provider_event" &&
                event.payload.kind === "interrupted",
            ).length
          }
          .
        </p>
        <p className="text-sm text-muted-foreground">
          VAD hangover: {hangoverMs} ms.
        </p>
        {latencies.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No voice turns measured in this session.
          </p>
        ) : (
          <ul className="text-sm text-muted-foreground">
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
          <p role="status" className="text-sm text-amber-700">
            Price data is stale (checked {stalePrices[0]?.checked},{" "}
            {stalePrices[0]?.ageDays} days ago). Costs are estimates.
          </p>
        ) : null}
      </section>

      <section aria-label="Transcript">
        <h2 className="mb-2 text-lg font-semibold">Transcript</h2>
        <div className="space-y-2">
          {transcript.map((entry) => (
            <p key={entry.id} id={`event-${entry.id}`} className="text-sm">
              <span className="font-medium">{entry.who}:</span> {entry.text}
            </p>
          ))}
        </div>
      </section>
    </main>
  );
}
