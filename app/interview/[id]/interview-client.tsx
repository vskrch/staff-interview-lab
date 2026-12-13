"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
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
import {
  ApiError,
  appendEvent,
  fetchSession,
  requestHint,
  runTurn,
  voiceToken,
  type LedgerEvent,
  type SessionView,
} from "@/lib/client/api";
import {
  createMockEars,
  requestMicrophone,
  type EarsController,
  type MockEars,
} from "@/lib/client/ears";
import { liveEars } from "@/lib/client/openai-ears";
import { createWebAudioSink, MouthController } from "@/lib/client/mouth";
import { Whiteboard } from "./whiteboard";
import type { DiagramRevision } from "@/lib/interview/types";
import { interviewerUnavailable } from "@/lib/interview/health";

interface Entry {
  eventId: string;
  speaker: "candidate" | "interviewer";
  text: string;
  kind: "turn" | "hint";
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function transcriptOf(events: LedgerEvent[]): Entry[] {
  const out: Entry[] = [];
  for (const event of events) {
    if (event.type === "candidate_turn") {
      out.push({
        eventId: event.eventId,
        speaker: "candidate",
        text: textOf(event.payload.text),
        kind: "turn",
      });
    } else if (event.type === "interviewer_turn") {
      const decision = event.payload.decision as
        { utterance?: string } | undefined;
      out.push({
        eventId: event.eventId,
        speaker: "interviewer",
        text: textOf(decision?.utterance),
        kind: "turn",
      });
    } else if (event.type === "hint_given") {
      out.push({
        eventId: event.eventId,
        speaker: "interviewer",
        text: textOf(event.payload.text),
        kind: "hint",
      });
    }
  }
  return out;
}

function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = String(Math.floor(total / 60)).padStart(2, "0");
  const seconds = String(total % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

export function InterviewClient({
  sessionId,
  hangoverMs,
}: {
  sessionId: string;
  hangoverMs: number;
}) {
  const router = useRouter();
  const [view, setView] = useState<SessionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [notice, setNotice] = useState<string | null>(null);
  const [voice, setVoice] = useState<"off" | "ready" | "failed">("off");
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const busyRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const mockEarsRef = useRef<MockEars | null>(null);
  const liveEarsRef = useRef<EarsController | null>(null);
  const mouthRef = useRef<MouthController | null>(null);
  const spokenRef = useRef<Set<string>>(new Set());
  const speakFromRef = useRef(0);
  const voiceTimingRef = useRef<{
    stoppedAt: number;
    transcriptAt: number;
  } | null>(null);
  const [repeatTarget, setRepeatTarget] = useState<string | null>(null);
  const holdStartRef = useRef(0);

  const refresh = useCallback(async () => {
    try {
      const next = await fetchSession(sessionId);
      setView(next);
      setError(null);
      return next;
    } catch (cause) {
      if (cause instanceof Error && "status" in cause && cause.status === 409) {
        setNotice("This session is open in another tab.");
      } else {
        setError(
          cause instanceof Error ? cause.message : "Cannot load the session",
        );
      }
      return null;
    }
  }, [sessionId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);

  const status = view?.state.status ?? "active";

  const tick = useCallback(async () => {
    if (busyRef.current || !view || view.state.status !== "active") return;
    busyRef.current = true;
    try {
      await runTurn(sessionId, {
        interviewerSpeaking: mouthRef.current?.playing ?? false,
      });
      await refresh();
    } catch {
      // The next tick retries; the gate keeps running.
    } finally {
      busyRef.current = false;
    }
  }, [refresh, sessionId, view]);

  useEffect(() => {
    const timer = setInterval(() => {
      void tick();
    }, 1500);
    return () => {
      clearInterval(timer);
    };
  }, [tick]);

  async function appendWithRetry(
    type: string,
    payload: unknown,
    eventId = crypto.randomUUID(),
  ) {
    if (!view) return;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const latest = attempt === 0 ? view : await refresh();
      if (!latest) return;
      try {
        await appendEvent(sessionId, {
          eventId,
          expectedVersion: latest.state.version,
          type,
          payload,
        });
        await refresh();
        return;
      } catch (cause) {
        if (cause instanceof ApiError && cause.code === "stale_diagram") return;
        const conflict =
          cause instanceof Error && "status" in cause && cause.status === 409;
        if (!conflict || attempt === 3) throw cause;
      }
    }
  }

  async function send() {
    const text = draft.trim();
    if (text === "" || busy || !view) return;
    setBusy(true);
    try {
      await appendWithRetry("candidate_turn", {
        text,
        source: "text",
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
      });
      setDraft("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send");
    } finally {
      setBusy(false);
    }
  }

  const submitVoice = useCallback(
    (text: string) => {
      const endedAt = new Date().toISOString();
      const startedAt = holdStartRef.current
        ? new Date(holdStartRef.current).toISOString()
        : endedAt;
      voiceTimingRef.current = {
        stoppedAt: holdStartRef.current || Date.now(),
        transcriptAt: Date.now(),
      };
      void appendWithRetry("candidate_turn", {
        text,
        source: "voice",
        startedAt,
        endedAt,
      });
    },
    // appendWithRetry reads the current view; a new view re-creates it.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- view is the dependency
    [view],
  );

  const voiceFallback = useCallback((reason: string) => {
    setVoice("failed");
    setVoiceNote(`Voice stopped (${reason}). Type your answer instead.`);
    inputRef.current?.focus();
  }, []);

  function ensureMouth(): MouthController {
    if (!mouthRef.current) {
      mouthRef.current = new MouthController({
        sessionId,
        createSink: () => createWebAudioSink(),
        hooks: {
          onDisabled: () => {
            setVoiceNote("Audio is unavailable; keep going in text.");
            inputRef.current?.focus();
          },
        },
      });
    }
    return mouthRef.current;
  }

  async function enableVoice() {
    setBusy(true);
    setVoiceNote(null);
    try {
      if (view?.state.config.input === "voice") {
        ensureMouth();
        speakFromRef.current = view.state.version;
      }
      const token = await voiceToken(sessionId);
      if (token.mode === "mock") {
        const ears = createMockEars(submitVoice);
        ears.start();
        mockEarsRef.current = ears;
      } else {
        const ears = liveEars({
          mintToken: async () => {
            const next = await voiceToken(sessionId);
            return next.token ? { token: next.token, model: next.model } : null;
          },
          getStream: () => requestMicrophone(),
          onTranscript: submitVoice,
          onFallback: voiceFallback,
        });
        liveEarsRef.current = ears;
        await ears.start();
      }
      setVoice("ready");
      setVoiceNote(
        token.mode === "mock"
          ? "Voice ready (mock). Hold Space to talk."
          : "Voice listening. Wear headphones to avoid echo.",
      );
    } catch (cause) {
      setVoice("failed");
      setVoiceNote(
        cause instanceof Error ? cause.message : "Voice could not start",
      );
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (voice !== "ready" || status !== "active") return;
    const typing = (target: EventTarget | null): boolean =>
      target instanceof HTMLElement &&
      target.closest("input, textarea, select, [contenteditable='true']") !==
        null;
    const down = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat || typing(event.target))
        return;
      event.preventDefault();
      holdStartRef.current = Date.now();
      mockEarsRef.current?.begin();
    };
    const up = (event: KeyboardEvent) => {
      if (event.code !== "Space" || typing(event.target)) return;
      if (!mockEarsRef.current) return;
      event.preventDefault();
      mockEarsRef.current.end();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [voice, status]);

  useEffect(
    () => () => {
      mockEarsRef.current?.stop();
      liveEarsRef.current?.stop();
    },
    [],
  );

  async function pause() {
    setBusy(true);
    try {
      await appendWithRetry("paused", { reason: "candidate" });
      mockEarsRef.current?.stop();
      liveEarsRef.current?.pause();
      mouthRef.current?.stop();
      setVoice("off");
      setVoiceNote("Voice paused with the session.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not pause");
    } finally {
      setBusy(false);
    }
  }

  async function resume() {
    setBusy(true);
    try {
      await appendWithRetry("resumed", {});
      mockEarsRef.current?.start();
      void liveEarsRef.current?.resume();
      if (mockEarsRef.current || liveEarsRef.current) {
        setVoice("ready");
        setVoiceNote("Voice is back.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not resume");
    } finally {
      setBusy(false);
    }
  }

  async function askForHint() {
    if (!view) return;
    setBusy(true);
    try {
      await requestHint(sessionId, crypto.randomUUID());
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not get a hint");
    } finally {
      setBusy(false);
    }
  }

  async function end() {
    setBusy(true);
    try {
      mockEarsRef.current?.stop();
      liveEarsRef.current?.stop();
      mouthRef.current?.stop();
      await appendWithRetry("ended", { reason: "candidate" });
      router.push(`/sessions/${sessionId}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not end");
      setBusy(false);
    }
  }

  async function askForQuestion() {
    if (!view) return;
    setBusy(true);
    try {
      await runTurn(sessionId, { explicitRequest: true });
      await refresh();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not reach the interviewer",
      );
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!view || voice !== "ready") return;
    const next = [...view.events]
      .reverse()
      .find(
        (event) =>
          (event.type === "interviewer_turn" || event.type === "hint_given") &&
          event.sequence > speakFromRef.current,
      );
    console.log(
      "speak-next",
      next?.sequence,
      next && spokenRef.current.has(next.eventId),
    );
    if (!next || spokenRef.current.has(next.eventId)) return;
    spokenRef.current.add(next.eventId);
    setRepeatTarget(next.eventId);
    const mouth = mouthRef.current;
    if (!mouth || mouth.disabled) return;
    const timing = voiceTimingRef.current;
    voiceTimingRef.current = null;
    void mouth.speak(next.eventId).then((spoke) => {
      if (!spoke || !timing) return;
      const now = Date.now();
      void appendWithRetry("provider_event", {
        kind: "latency",
        detail: {
          stage: "voiceTurn",
          speechStoppedToTranscriptMs: Math.max(
            0,
            timing.transcriptAt - timing.stoppedAt,
          ),
          transcriptToDecisionMs: Math.max(0, now - timing.transcriptAt),
          decisionToAudioMs: 0,
          totalMs: Math.max(0, now - timing.stoppedAt),
          vadHangoverMs: hangoverMs,
        },
      });
    });
    // appendWithRetry reads the current view; a new view re-creates it.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- view is the dependency
  }, [hangoverMs, sessionId, view, voice]);

  const onRevision = useCallback(
    (revision: DiagramRevision) => {
      void appendWithRetry("diagram_revision", revision);
    },
    // appendWithRetry reads the current view; a new view re-creates it.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- view is the dependency
    [view],
  );

  const entries = useMemo(
    () => (view ? transcriptOf(view.events) : []),
    [view],
  );

  const unavailable = view ? interviewerUnavailable(view.events) : false;

  const elapsed =
    view === null
      ? 0
      : view.state.activeElapsedMs +
        (view.state.status === "active"
          ? Math.max(0, now - Date.parse(view.state.lastEventAt))
          : 0);

  if (error && view === null) {
    return (
      <main className="mx-auto flex min-h-screen max-w-xl items-center px-6">
        <Card className="w-full p-6">
          <h1 className="text-xl font-semibold">Session unavailable</h1>
          <p role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
          <Button className="mt-4" onClick={() => void refresh()}>
            Retry
          </Button>
        </Card>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b px-4 py-2">
        <span className="font-semibold">Staff Interview Lab</span>
        {view?.providerMode === "mock" ? <Badge>Mock provider</Badge> : null}
        <span className="ml-auto font-mono text-sm" aria-label="Active time">
          {clock(elapsed)}
        </span>
        {view ? (
          <span className="font-mono text-sm" aria-label="Session spend">
            ${view.state.spendUsd.toFixed(3)}
          </span>
        ) : null}
        <Badge variant={status === "active" ? "default" : "secondary"}>
          {status}
        </Badge>
        {status === "active" ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void pause()}
            disabled={busy}
          >
            Pause
          </Button>
        ) : null}
        {status === "paused" ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void resume()}
            disabled={busy}
          >
            Resume
          </Button>
        ) : null}
        <Button
          variant="outline"
          size="sm"
          onClick={() => void askForQuestion()}
          disabled={busy || status !== "active"}
        >
          Ready for a question
        </Button>
        {view?.state.config.mode === "guided" ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void askForHint()}
            disabled={busy || status !== "active"}
          >
            Hint
          </Button>
        ) : null}
        {view?.state.config.input === "voice" ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (repeatTarget) void mouthRef.current?.speak(repeatTarget);
            }}
            disabled={!repeatTarget || busy || status !== "active"}
          >
            Repeat
          </Button>
        ) : null}
        {view?.state.config.input === "voice" && voice !== "ready" ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void enableVoice()}
            disabled={busy || status !== "active"}
          >
            Enable voice
          </Button>
        ) : null}
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              variant="destructive"
              size="sm"
              disabled={busy || status === "ended"}
            >
              End
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>End this session?</AlertDialogTitle>
              <AlertDialogDescription>
                The transcript and debrief stay on this machine until you delete
                them.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep going</AlertDialogCancel>
              <AlertDialogAction onClick={() => void end()}>
                End session
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </header>

      {voiceNote ? (
        <p
          role="status"
          className="border-b bg-muted px-4 py-2 text-sm text-muted-foreground"
        >
          {voiceNote}
        </p>
      ) : null}

      {unavailable ? (
        <p
          role="status"
          className="border-b border-amber-500/40 bg-amber-50 px-4 py-2 text-sm"
        >
          Interviewer unavailable, retrying.
        </p>
      ) : null}

      <div className="grid flex-1 gap-4 p-4 lg:grid-cols-[1fr_24rem]">
        <section
          aria-label="Whiteboard"
          className="h-[calc(100vh-6rem)] overflow-hidden rounded-md border"
        >
          {view ? (
            <Whiteboard
              initialScene={view.state.latestScene}
              initialClientSeq={view.state.latestClientSeq}
              onRevision={onRevision}
              readOnly={view.state.status === "ended"}
            />
          ) : null}
        </section>

        <aside className="flex min-h-0 flex-col gap-3">
          {notice ? (
            <p
              role="status"
              className="rounded-md border border-amber-500/40 bg-amber-50 p-2 text-sm"
            >
              {notice}
            </p>
          ) : null}
          {error ? (
            <p
              role="alert"
              className="rounded-md border border-destructive/40 p-2 text-sm text-destructive"
            >
              {error}
            </p>
          ) : null}

          <div
            aria-live="polite"
            aria-label="Transcript"
            className="flex-1 space-y-2 overflow-y-auto rounded-md border bg-card p-3"
          >
            {entries.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                The interview starts in a moment.
              </p>
            ) : (
              entries.map((entry) => (
                <p key={entry.eventId} className="text-sm">
                  <span className="font-medium">
                    {entry.speaker === "candidate" ? "You" : "Interviewer"}
                    {entry.kind === "hint" ? " (hint)" : ""}:
                  </span>{" "}
                  <span
                    className={entry.kind === "hint" ? "italic" : undefined}
                  >
                    {entry.text}
                  </span>
                </p>
              ))
            )}
          </div>

          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <Input
              ref={inputRef}
              aria-label="Your answer"
              placeholder="Type your answer"
              value={draft}
              onChange={(event) => {
                if (mouthRef.current?.playing) {
                  const playedMs = mouthRef.current.stop();
                  void appendWithRetry("provider_event", {
                    kind: "interrupted",
                    detail: { playedMs },
                  });
                }
                setDraft(event.target.value);
              }}
              disabled={busy || status !== "active"}
            />
            <Button
              type="submit"
              disabled={busy || status !== "active" || draft.trim() === ""}
            >
              Send
            </Button>
          </form>
        </aside>
      </div>
    </main>
  );
}
