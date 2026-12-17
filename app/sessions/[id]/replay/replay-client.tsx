"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, AudioLines, SkipBack, SkipForward } from "lucide-react";
import { Button } from "@/components/ui/button";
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
      // A silent `wait` decision is stored with an empty utterance.
      if (event.payload.decision.utterance.trim() === "") continue;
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

function sceneAt(
  events: SessionEvent[],
  at: number,
): { scene: unknown[] | null; key: string } {
  let scene: unknown[] | null = null;
  let key = "none";
  for (const event of events) {
    if (event.sequence > at) break;
    if (event.type === "diagram_revision") {
      scene = event.payload.scene;
      key = event.eventId;
    }
  }
  return { scene, key };
}

export function ReplayClient({ sessionId }: { sessionId: string }) {
  const search = useSearchParams();
  const [view, setView] = useState<SessionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const initialized = useRef(false);

  const load = useCallback(async () => {
    setView(null);
    setError(null);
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
        target.closest("input, textarea, select, [tabindex]")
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
        <div className="surface w-full p-6">
          <p className="label">Replay</p>
          <h1 className="font-display mt-2 text-3xl">Replay unavailable</h1>
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button size="sm" onClick={() => void load()}>
              Try again
            </Button>
            <Link
              className="mt-5 inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
              href={`/sessions/${sessionId}`}
            >
              <ArrowLeft aria-hidden="true" className="size-3.5" />
              Back to the debrief
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (!view || at === null) {
    return (
      <main className="mx-auto max-w-4xl px-6 py-10">
        <p role="status" className="text-sm text-muted-foreground">
          Loading the replay…
        </p>
      </main>
    );
  }

  const events = view.events as unknown as SessionEvent[];
  const state = stateAt(events, at);
  const entries = entriesUpTo(events, at);
  const { scene, key: sceneKey } = sceneAt(events, at);

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col px-5 pb-16 sm:px-8">
      <header className="sticky top-0 z-20 -mx-5 mb-8 flex flex-wrap items-center gap-3 border-b border-border bg-background/85 px-5 py-3 backdrop-blur-xl sm:-mx-8 sm:px-8">
        <Link
          href="/"
          className="font-mono text-[11px] font-semibold uppercase tracking-[0.2em] text-foreground/80 transition-colors hover:text-primary"
        >
          Staff Interview Lab
        </Link>
        <span className="h-4 w-px bg-border" />
        <h1 className="font-display text-2xl">Replay</h1>
        <span className="text-xs text-muted-foreground">
          Read-only; nothing is appended.
        </span>
        <Link
          className="ml-auto inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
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
          <SkipBack aria-hidden="true" />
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
          <SkipForward aria-hidden="true" />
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
      <p className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <AudioLines aria-hidden="true" className="size-3.5 text-primary" />
          {clock(state.activeElapsedMs)}
        </span>
        <span>{state.phase.replaceAll("_", " ")}</span>
        <span>{state.status}</span>
        <span>Arrow keys, Home and End step the ledger</span>
      </p>

      <div className="mt-6 grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <section
          aria-label="Diagram at this event"
          className="h-[62vh] overflow-hidden rounded-xl border border-border bg-[#10120c]"
        >
          {scene ? (
            <Whiteboard
              key={sceneKey}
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
          tabIndex={0}
          className="flex max-h-[62vh] flex-col gap-5 overflow-y-auto rounded-xl border border-border bg-card/50 p-4"
        >
          {entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nothing spoken yet at this event.
            </p>
          ) : (
            entries.map((entry) => (
              <article key={entry.eventId}>
                <p className="label mb-1.5">
                  {entry.speaker === "candidate" ? "You" : "Interviewer"}
                </p>
                <p className="whitespace-pre-wrap text-sm leading-7 text-foreground/85">
                  {entry.text}
                </p>
              </article>
            ))
          )}
        </section>
      </div>
    </main>
  );
}
