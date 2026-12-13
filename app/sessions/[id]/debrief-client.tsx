"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  fetchSession,
  runAssessment,
  type AssessmentView,
  type LedgerEvent,
  type SessionView,
} from "@/lib/client/api";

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

function ScoreCard({ assessment }: { assessment: AssessmentView }) {
  return (
    <div className="flex flex-col gap-4">
      <Card className="p-4">
        <h2 className="text-lg font-semibold">
          {assessment.overall === null
            ? `Not enough evidence for an overall score (${String(assessment.coveragePct)}% coverage)`
            : `${assessment.overall.toFixed(1)} / 4 at ${String(assessment.coveragePct)}% coverage`}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {assessment.summary}
        </p>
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
                    {item.quote ??
                      item.node ??
                      (item.edge ? `${item.edge.from} to ${item.edge.to}` : "")}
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

export function DebriefClient({ sessionId }: { sessionId: string }) {
  const [view, setView] = useState<SessionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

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
        <Link className="ml-auto text-sm underline" href="/sessions">
          All sessions
        </Link>
      </header>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {assessment ? (
        <ScoreCard assessment={assessment} />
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

      <section aria-label="Transcript">
        <h2 className="mb-2 text-lg font-semibold">Transcript</h2>
        <div className="space-y-2">
          {transcript.map((entry) => (
            <p key={entry.id} className="text-sm">
              <span className="font-medium">{entry.who}:</span> {entry.text}
            </p>
          ))}
        </div>
      </section>
    </main>
  );
}
