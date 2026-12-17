"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AudioLines,
  Lightbulb,
  Mic,
  Pause as PauseIcon,
  Play,
  Repeat2,
  Send as SendIcon,
  Volume2,
} from "lucide-react";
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
  getClientId,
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
import { MicMonitor } from "@/lib/client/mic-monitor";
import { createWebAudioSink, MouthController } from "@/lib/client/mouth";
import { Whiteboard } from "./whiteboard";
import type { DiagramRevision } from "@/lib/interview/types";
import type { VadConfig } from "@/lib/interview/vad";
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
      const text = textOf(decision?.utterance);
      // A silent `wait` decision is stored with an empty utterance.
      if (text.trim() === "") continue;
      out.push({
        eventId: event.eventId,
        speaker: "interviewer",
        text,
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

/** Owns the one-second tick so the transcript does not re-render with it. */
function Elapsed({ state }: { state: SessionView["state"] }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  const elapsed =
    state.activeElapsedMs +
    (state.status === "active"
      ? Math.max(0, now - Date.parse(state.lastEventAt))
      : 0);
  return (
    <span
      role="timer"
      className="font-mono text-2xl tabular-nums tracking-tight"
      aria-label="Active time"
    >
      {clock(elapsed)}
    </span>
  );
}

export function InterviewClient({
  sessionId,
  vad,
}: {
  sessionId: string;
  vad: VadConfig;
}) {
  const hangoverMs = vad.hangoverMs;
  const router = useRouter();
  const [view, setView] = useState<SessionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [voice, setVoice] = useState<"off" | "ready" | "failed">("off");
  const [voiceKind, setVoiceKind] = useState<"mock" | "live">("mock");
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [level, setLevel] = useState(0);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const mockEarsRef = useRef<MockEars | null>(null);
  const liveEarsRef = useRef<EarsController | null>(null);
  const mouthRef = useRef<MouthController | null>(null);
  const micMonitorRef = useRef<MicMonitor | null>(null);
  const spokenRef = useRef<Set<string>>(new Set());
  const speakFromRef = useRef(0);
  const voiceTimingRef = useRef<{
    stoppedAt: number;
    transcriptAt: number;
  } | null>(null);
  const [repeatTarget, setRepeatTarget] = useState<string | null>(null);
  const holdStartRef = useRef(0);
  const startingRef = useRef(false);
  const candidateSpeakingRef = useRef(false);
  const leavingRef = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const next = await fetchSession(sessionId);
      setView((previous) =>
        previous !== null &&
        previous.state.version === next.state.version &&
        previous.providerMode === next.providerMode
          ? previous
          : next,
      );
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

  // Keyboard-first: a text room opens with the answer input focused, so the
  // whole flow runs without Tab-ing through the whiteboard first.
  const focusedOnLoad = useRef(false);
  useEffect(() => {
    if (focusedOnLoad.current || !view) return;
    focusedOnLoad.current = true;
    if (view.state.config.input === "text" && view.state.status === "active") {
      inputRef.current?.focus();
    }
  }, [view]);

  const status = view?.state.status ?? "active";

  const tick = useCallback(async () => {
    if (busyRef.current || !view || view.state.status !== "active") return;
    busyRef.current = true;
    try {
      await runTurn(sessionId, {
        interviewerSpeaking: mouthRef.current?.playing ?? false,
        candidateSpeaking: candidateSpeakingRef.current,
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
    // Clear before awaiting so text typed while the append is in flight starts
    // a fresh draft instead of appending to the already-sent answer.
    setDraft("");
    setBusy(true);
    try {
      await appendWithRetry("candidate_turn", {
        text,
        source: "text",
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send");
      // Restore the failed text only if nothing newer has been typed.
      setDraft((current) => (current === "" ? text : current));
    } finally {
      setBusy(false);
    }
  }

  const appendRef = useRef(appendWithRetry);
  appendRef.current = appendWithRetry;

  const submitVoice = useCallback((text: string) => {
    const trimmed = text.trim();
    if (trimmed === "") return;
    const endedAt = new Date().toISOString();
    const startedAt = holdStartRef.current
      ? new Date(holdStartRef.current).toISOString()
      : endedAt;
    voiceTimingRef.current = {
      stoppedAt: holdStartRef.current || Date.now(),
      transcriptAt: Date.now(),
    };
    void appendRef
      .current("candidate_turn", {
        text: trimmed,
        source: "voice",
        startedAt,
        endedAt,
      })
      .catch((cause: unknown) => {
        setError(
          cause instanceof Error ? cause.message : "Could not send voice",
        );
      });
  }, []);

  const stopMic = useCallback(() => {
    micMonitorRef.current?.stop();
    micMonitorRef.current = null;
    candidateSpeakingRef.current = false;
    setLevel(0);
  }, []);

  // When time or budget ends the session on the server, the room cleans up the
  // same way as a manual End and opens the debrief instead of leaving a dead
  // microphone open on the interview screen.
  useEffect(() => {
    if (status !== "ended" || leavingRef.current) return;
    leavingRef.current = true;
    mockEarsRef.current?.stop();
    liveEarsRef.current?.stop();
    mouthRef.current?.stop();
    stopMic();
    setSpeaking(false);
    setVoice("off");
    router.push(`/sessions/${sessionId}`);
  }, [router, sessionId, status, stopMic]);

  const interruptForSpeech = useCallback(() => {
    const mouth = mouthRef.current;
    if (!mouth?.playing) return;
    const playedMs = mouth.stop();
    setSpeaking(false);
    void appendRef
      .current("provider_event", {
        kind: "interrupted",
        detail: { playedMs, stage: "mouth" },
      })
      .catch(() => undefined);
  }, []);

  const voiceFallback = useCallback(
    (reason: string) => {
      stopMic();
      setVoice("failed");
      setVoiceNote(`Voice stopped (${reason}). Type your answer instead.`);
      inputRef.current?.focus();
    },
    [stopMic],
  );

  function ensureMouth(): MouthController {
    if (!mouthRef.current) {
      mouthRef.current = new MouthController({
        sessionId,
        clientId: getClientId(),
        createSink: () => createWebAudioSink(),
        hooks: {
          onEvent: (kind) => {
            if (kind === "audioStarted") setSpeaking(true);
            if (kind === "audioEnded") setSpeaking(false);
            if (kind === "error" || kind === "disabled") setSpeaking(false);
          },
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
    if (startingRef.current || busy || voice === "ready") return;
    startingRef.current = true;
    setBusy(true);
    setVoiceNote(null);
    try {
      mockEarsRef.current?.stop();
      mockEarsRef.current = null;
      liveEarsRef.current?.stop();
      liveEarsRef.current = null;
      stopMic();
      if (view?.state.config.input === "voice") {
        ensureMouth();
        speakFromRef.current = view.state.version;
      }
      const token = await voiceToken(sessionId);
      setVoiceKind(token.mode);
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
          onProviderEvent: (kind, detail) => {
            void appendRef
              .current("provider_event", { kind, detail })
              .catch(() => undefined);
          },
          onStream: (stream) => {
            stopMic();
            const monitor = new MicMonitor({
              stream,
              config: vad,
              onLevel: setLevel,
              onSpeechStarted: () => {
                candidateSpeakingRef.current = true;
                interruptForSpeech();
              },
              onSpeechStopped: () => {
                candidateSpeakingRef.current = false;
                liveEarsRef.current?.speechStopped();
              },
              onError: () => {
                setVoiceNote("The microphone stopped. Keep going in text.");
              },
            });
            micMonitorRef.current = monitor;
            try {
              monitor.start();
            } catch {
              setVoiceNote("This browser cannot open the microphone.");
            }
          },
        });
        liveEarsRef.current = ears;
        await ears.start();
        if (!ears.connected) {
          throw new Error("Voice could not connect. Keep going in text.");
        }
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
      startingRef.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    if (voice !== "ready" || status !== "active") return;
    const typing = (target: EventTarget | null): boolean =>
      target instanceof HTMLElement &&
      target.closest(
        "input, textarea, select, button, a, summary, [contenteditable='true'], [role='button'], [role='dialog']",
      ) !== null;
    const down = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat || typing(event.target))
        return;
      event.preventDefault();
      holdStartRef.current = Date.now();
      if (mockEarsRef.current) candidateSpeakingRef.current = true;
      mockEarsRef.current?.begin();
    };
    const up = (event: KeyboardEvent) => {
      if (event.code !== "Space" || typing(event.target)) return;
      if (!mockEarsRef.current) return;
      event.preventDefault();
      candidateSpeakingRef.current = false;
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
      micMonitorRef.current?.stop();
      mouthRef.current?.dispose();
      mockEarsRef.current = null;
      liveEarsRef.current = null;
      micMonitorRef.current = null;
      mouthRef.current = null;
      candidateSpeakingRef.current = false;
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
      stopMic();
      setSpeaking(false);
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
    leavingRef.current = true;
    try {
      mockEarsRef.current?.stop();
      liveEarsRef.current?.stop();
      mouthRef.current?.stop();
      stopMic();
      setSpeaking(false);
      await appendWithRetry("ended", { reason: "candidate" });
      router.push(`/sessions/${sessionId}`);
    } catch (cause) {
      leavingRef.current = false;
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
          event.sequence > speakFromRef.current &&
          !spokenRef.current.has(event.eventId),
      );
    if (!next) return;
    spokenRef.current.add(next.eventId);
    const silent =
      next.type === "interviewer_turn" &&
      textOf(
        (next.payload.decision as { utterance?: string } | undefined)
          ?.utterance,
      ).trim() === "";
    if (silent) {
      // A wait settles the pending turn with no audio; discard the old voice
      // timing so a later spoken check-in is not measured from it.
      voiceTimingRef.current = null;
      return;
    }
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

  const onRevision = useCallback((revision: DiagramRevision) => {
    void appendRef.current("diagram_revision", revision).catch(() => undefined);
  }, []);

  const entries = useMemo(
    () => (view ? transcriptOf(view.events) : []),
    [view],
  );

  useEffect(() => {
    const node = transcriptRef.current;
    if (!node) return;
    const nearBottom =
      node.scrollHeight - node.scrollTop - node.clientHeight < 80;
    if (nearBottom) node.scrollTop = node.scrollHeight;
  }, [entries.length]);

  const unavailable = view ? interviewerUnavailable(view.events) : false;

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

  const inputMode = view?.state.config.input ?? "text";
  const awaitingReply = (() => {
    if (status !== "active" || !view) return false;
    let lastCandidate = 0;
    let lastDecision = 0;
    for (const event of view.events) {
      if (event.type === "candidate_turn") lastCandidate = event.sequence;
      else if (event.type === "interviewer_turn" || event.type === "hint_given")
        lastDecision = event.sequence;
    }
    return lastCandidate > lastDecision;
  })();
  const audioState =
    voice === "failed"
      ? "Text fallback"
      : inputMode !== "voice"
        ? "Text session"
        : voice !== "ready"
          ? "Audio off"
          : speaking
            ? "Interviewer speaking"
            : awaitingReply
              ? "Thinking"
              : "Listening";
  const cardLabel = view?.state.config.cardId.replaceAll("-", " ") ?? "session";
  const padLevel = 0.25 + level * 0.75;

  return (
    <main className="flex min-h-screen flex-col">
      <h1 className="sr-only">System design interview: {cardLabel}</h1>
      <header className="sticky top-0 z-20 border-b border-border bg-background/85 backdrop-blur-xl">
        <div className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 sm:px-6">
          <Link
            href="/"
            className="font-mono text-[11px] font-semibold uppercase tracking-[0.2em] text-foreground/80 transition-colors hover:text-primary"
          >
            Staff Interview Lab
          </Link>
          {view?.providerMode === "mock" ? (
            <Badge variant="outline">Mock provider</Badge>
          ) : null}
          <span className="hidden h-4 w-px bg-border sm:block" />
          <span className="hidden font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground sm:block">
            {cardLabel}
          </span>

          <div className="order-last flex w-full items-center gap-3 sm:order-none sm:ml-auto sm:w-auto">
            <div className="flex items-baseline gap-2">
              {view ? (
                <Elapsed state={view.state} />
              ) : (
                <span
                  role="timer"
                  className="font-mono text-2xl tabular-nums tracking-tight"
                  aria-label="Active time"
                >
                  00:00
                </span>
              )}
            </div>
            {view ? (
              <span
                role="group"
                className="font-mono text-[11px] tabular-nums text-muted-foreground"
                aria-label="Session spend"
              >
                ${view.state.spendUsd.toFixed(3)}
              </span>
            ) : null}
            <Badge variant={status === "active" ? "default" : "secondary"}>
              {status}
            </Badge>
          </div>

          <div className="ml-auto flex items-center gap-1.5 sm:ml-0">
            {status === "active" ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void pause()}
                disabled={busy}
                aria-label="Pause"
              >
                <PauseIcon aria-hidden="true" />
                <span className="hidden sm:inline">Pause</span>
              </Button>
            ) : null}
            {status === "paused" ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void resume()}
                disabled={busy}
              >
                <Play aria-hidden="true" />
                Resume
              </Button>
            ) : null}
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || status === "ended"}
                  className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                >
                  End
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>End this session?</AlertDialogTitle>
                  <AlertDialogDescription>
                    The transcript and debrief stay on this machine until you
                    delete them.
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
          </div>
        </div>
      </header>

      {voiceNote ? (
        <p
          role="status"
          className="border-b border-border bg-primary/[0.06] px-4 py-2 text-xs text-foreground/75 sm:px-6"
        >
          {voiceNote}
        </p>
      ) : null}

      {unavailable ? (
        <p
          role="status"
          className="border-b border-chart-2/30 bg-chart-2/[0.07] px-4 py-2 text-xs text-chart-2 sm:px-6"
        >
          Interviewer unavailable, retrying.
        </p>
      ) : null}

      <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_400px] xl:grid-cols-[minmax(0,1fr)_440px]">
        <section
          aria-label="Whiteboard"
          className="relative h-[54vh] overflow-hidden border-b border-border bg-[#10120c] lg:h-[calc(100vh-3.5rem)] lg:border-b-0"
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

        <aside className="flex min-h-0 flex-col border-border bg-card/40 lg:border-l">
          <div className="flex items-center gap-3 border-b border-border px-4 py-3">
            <div className="flex size-9 items-center justify-center rounded-full border border-primary/30 bg-primary/10">
              <AudioLines aria-hidden="true" className="size-4 text-primary" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium">Interviewer</p>
              <p
                className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground"
                aria-live="polite"
              >
                <span
                  className={`size-1.5 rounded-full ${
                    speaking
                      ? "bg-primary"
                      : awaitingReply
                        ? "bg-chart-2"
                        : "bg-muted-foreground/60"
                  }`}
                />
                {audioState}
              </p>
            </div>
            <div
              className="ml-auto flex items-end gap-[3px]"
              aria-hidden="true"
            >
              {[0.45, 0.7, 1, 0.6, 0.85, 0.5, 0.75].map((height, index) => (
                <span
                  key={index}
                  className="w-[3px] rounded-full bg-primary/70 transition-[height] duration-150"
                  style={{
                    height: `${String((speaking || voice === "ready" ? height : 0.25) * 22 * padLevel + 4)}px`,
                  }}
                />
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-2 px-4 py-3">
            {notice ? (
              <p
                role="status"
                className="rounded-lg border border-chart-2/30 bg-chart-2/[0.07] p-2.5 text-xs text-chart-2"
              >
                {notice}
              </p>
            ) : null}
            {error ? (
              <p
                role="alert"
                className="rounded-lg border border-destructive/30 p-2.5 text-xs text-destructive"
              >
                {error}
              </p>
            ) : null}
          </div>

          <div
            ref={transcriptRef}
            role="log"
            aria-live="polite"
            aria-label="Transcript"
            tabIndex={0}
            className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-4 pt-1"
          >
            {entries.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                The interview starts in a moment.
              </p>
            ) : (
              entries.map((entry) => (
                <article
                  key={entry.eventId}
                  className={
                    entry.kind === "hint"
                      ? "rounded-xl border border-chart-2/25 bg-chart-2/[0.05] p-3"
                      : undefined
                  }
                >
                  <p
                    className={`label mb-1.5 ${
                      entry.speaker === "candidate"
                        ? "text-primary/80"
                        : "text-muted-foreground"
                    }`}
                  >
                    {entry.speaker === "candidate" ? "You:" : "Interviewer:"}
                    {entry.kind === "hint" ? " · hint" : ""}
                  </p>
                  <p
                    className={`whitespace-pre-wrap text-[14.5px] leading-7 ${
                      entry.kind === "hint"
                        ? "italic text-foreground/80"
                        : "text-foreground/90"
                    }`}
                  >
                    {entry.text}
                  </p>
                </article>
              ))
            )}
            {awaitingReply ? (
              <p className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
                <span className="flex gap-1">
                  <span className="size-1 animate-pulse rounded-full bg-chart-2" />
                  <span className="size-1 animate-pulse rounded-full bg-chart-2 [animation-delay:150ms]" />
                  <span className="size-1 animate-pulse rounded-full bg-chart-2 [animation-delay:300ms]" />
                </span>
                Interviewer is thinking
              </p>
            ) : null}
          </div>

          <div className="border-t border-border p-3">
            {inputMode === "voice" && voice !== "ready" ? (
              <div className="mb-3 flex items-center gap-3 rounded-xl border border-border bg-background/50 p-3">
                <div className="flex size-10 items-center justify-center rounded-full bg-primary/10">
                  <Mic aria-hidden="true" className="size-4 text-primary" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">Join the room</p>
                  <p className="text-xs text-muted-foreground">
                    Microphone off. Join and speak naturally; the room listens
                    for your turn.
                  </p>
                </div>
                <Button
                  size="sm"
                  onClick={() => void enableVoice()}
                  disabled={busy || status !== "active"}
                >
                  Enable voice
                </Button>
              </div>
            ) : null}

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
                placeholder={
                  status === "paused" ? "Session paused" : "Type your answer"
                }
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
                // Stays enabled while active (SPEC §14) so sending never drops
                // keyboard focus; `busy` only blocks the submit itself.
                disabled={status !== "active"}
              />
              <Button
                type="submit"
                size="icon"
                aria-label="Send"
                disabled={busy || status !== "active" || draft.trim() === ""}
              >
                <SendIcon aria-hidden="true" />
              </Button>
            </form>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void askForQuestion()}
                disabled={busy || status !== "active"}
              >
                <Volume2 aria-hidden="true" />
                Ready for a question
              </Button>
              {view?.state.config.mode === "guided" ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void askForHint()}
                  disabled={busy || status !== "active"}
                >
                  <Lightbulb aria-hidden="true" />
                  Hint
                </Button>
              ) : null}
              {inputMode === "voice" ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (repeatTarget)
                      void mouthRef.current?.speak(repeatTarget);
                  }}
                  disabled={!repeatTarget || busy || status !== "active"}
                >
                  <Repeat2 aria-hidden="true" />
                  Repeat
                </Button>
              ) : null}
              <span className="ml-auto font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
                {speaking
                  ? "Audio playing"
                  : voiceKind === "live"
                    ? "Speak naturally"
                    : "Space to talk"}
              </span>
            </div>
          </div>
        </aside>
      </div>
    </main>
  );
}
