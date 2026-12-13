"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fetchSession, type SessionView } from "@/lib/client/api";
import { stateAt } from "@/lib/interview/fold";
import type { SessionEvent } from "@/lib/interview/types";
import { Whiteboard } from "@/app/interview/[id]/whiteboard";

function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

interface Entry {
  eventId: string;
  speaker: "candidate" | "interviewer";
  text: string;
  sequence: number;
}

function entriesUpTo(events: SessionEvent[], at: number): Entry[] {
  const out: Entry[] = [];
  for (const event of events) {
    if (event.sequence > at) break;
    if (event.type === "candidate_turn") {
      out.push({
        eventId: event.eventId,
        speaker: "candidate",
        text: event.payload.text,
        sequence: event.sequence,
      });
    } else if (event.type === "interviewer_turn") {
      out.push({
        eventId: event.eventId,
        speaker: "interviewer",
        text: event.payload.decision.utterance,
        sequence: event.sequence,
      });
    } else if (event.type === "hint_given") {
      out.push({
        eventId: event.eventId,
        speaker: "interviewer",
        text: event.payload.text,
        sequence: event.sequence,
      });
    }
  }
  return out;
}

function sceneUpTo(events: SessionEvent[], at: number): unknown[] | null {
  let scene: unknown[] | null = null;
  for (const event of events) {
    if (event.sequence > at) break;
    if (event.type === "diagram_revision") scene = event.payload.scene;
  }
  return scene;
}

export function ReplayClient({ sessionId }: { sessionId: string }) {
  const search = useSearchParams();
  const [view, setView] = useState<SessionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const initialized = useRef(false);

  useEffect(() => {
    fetchSession(sessionId)
      .then((next) => {
        setView(next);
        setError(null);
      })
      .catch((cause: unknown) => {
        setError(
          cause instanceof Error ? cause.message : "Cannot load the session",
        );
      });
  }, [sessionId]);

  const last = useMemo(() => view?.events.at(-1)?.sequence ?? 0, [view]);
  const first = 1;

  useEffect(() => {
    if (!view || initialized.current) return;
    initialized.current = true;
    const requested = Number(search.get("at"));
    setAt(
      Number.isInteger(requested) && requested >= first && requested <= last
        ? requested
        : last,
    );
  }, [first, last, search, view]);

  const step = useCallback(
    (delta: number) => {
      setAt((current) => {
        const value = current ?? last;
        return Math.min(last, Math.max(first, value + delta));
      });
    },
    [first, last],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest("input, textarea, select")
      ) {
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        step(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        step(1);
      } else if (event.key === "Home") {
        event.preventDefault();
        setAt(first);
      } else if (event.key === "End") {
        event.preventDefault();
        setAt(last);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [first, last, step]);

  if (error && !view) {
    return (
      <main className="mx-auto flex min-h-screen max-w-xl items-center px-6">
        <Card className="w-full p-6">
          <h1 className="text-xl font-semibold">Replay unavailable</h1>
          <p role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
          <Link
            className="mt-4 inline-block text-sm underline"
            href={`/sessions/${sessionId}`}
          >
            Back to the debrief
          </Link>
        </Card>
      </main>
    );
  }

  if (!view || at === null) {
    return (
      <main className="mx-auto max-w-4xl px-6 py-10">
        <p className="text-sm text-muted-foreground">Loading the replay…</p>
      </main>
    );
  }

  const events = view.events as unknown as SessionEvent[];
  const state = stateAt(events, at);
  const entries = entriesUpTo(events, at);
  const scene = sceneUpTo(events, at);

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-6 px-6 py-10">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">Replay</h1>
        <span className="text-sm text-muted-foreground">
          Read-only; nothing is appended.
        </span>
        <Link
          className="ml-auto text-sm underline"
          href={`/sessions/${sessionId}`}
        >
          Debrief
        </Link>
      </header>

      <div
        role="group"
        aria-label="Scrubber"
        className="flex flex-wrap items-center gap-2"
      >
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setAt(first);
          }}
          disabled={at <= first}
        >
          First
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            step(-1);
          }}
          disabled={at <= first}
        >
          Previous
        </Button>
        <span aria-live="polite" className="min-w-40 text-sm">
          Event {at} of {last}
        </span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            step(1);
          }}
          disabled={at >= last}
        >
          Next
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setAt(last);
          }}
          disabled={at >= last}
        >
          Last
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Active time {clock(state.activeElapsedMs)}. Phase {state.phase}. Status{" "}
        {state.status}. Arrow keys, Home and End step the ledger.
      </p>

      <div className="grid gap-4 lg:grid-cols-[1fr_24rem]">
        <section
          aria-label="Diagram at this event"
          className="h-[60vh] overflow-hidden rounded-md border"
        >
          {scene ? (
            <Whiteboard
              initialScene={scene}
              initialClientSeq={0}
              onRevision={() => undefined}
              readOnly
            />
          ) : (
            <p className="p-4 text-sm text-muted-foreground">
              No diagram yet at this event.
            </p>
          )}
        </section>
        <section
          aria-label="Transcript at this event"
          className="max-h-[60vh] space-y-2 overflow-y-auto rounded-md border bg-card p-3"
        >
          {entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nothing spoken yet at this event.
            </p>
          ) : (
            entries.map((entry) => (
              <p key={entry.eventId} className="text-sm">
                <span className="font-medium">
                  {entry.speaker === "candidate" ? "You" : "Interviewer"}:
                </span>{" "}
                {entry.text}
              </p>
            ))
          )}
        </section>
      </div>
    </main>
  );
}
