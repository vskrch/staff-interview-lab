/**
 * Mouth (SPEC §9): asks the server to speak one stored interviewer utterance,
 * then schedules the returned PCM on a back-to-back Web Audio timeline.
 *
 * The transport and the audio sink are injected so interruption, Repeat and the
 * three-failure cutoff are testable without a browser audio device.
 */
import { createPcm16Decoder } from "@/lib/interview/pcm";

export interface MouthSink {
  currentTimeMs(): number;
  /** Schedule samples at an absolute sink time; returns their duration. */
  schedule(samples: Float32Array<ArrayBuffer>, atMs: number): number;
  stop(): void;
  close?(): void;
}

export interface MouthHooks {
  onEvent?: (
    kind: "audioStarted" | "audioEnded" | "error" | "disabled",
    detail: Record<string, unknown>,
  ) => void;
  onDisabled?: () => void;
}

export class MouthController {
  private readonly fetchImpl: typeof fetch;
  private readonly sink: MouthSink;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private startedAtMs = 0;
  /** Invalidates a read loop when playback is stopped or replaced. */
  private generation = 0;
  playing = false;
  disabled = false;
  lastEventId: string | null = null;

  constructor(
    private readonly input: {
      sessionId: string;
      clientId: string;
      createSink: () => MouthSink;
      fetchImpl?: typeof fetch;
      hooks?: MouthHooks;
    },
  ) {
    this.fetchImpl = input.fetchImpl ?? ((...args) => fetch(...args));
    this.sink = input.createSink();
  }

  private emit(
    kind: "audioStarted" | "audioEnded" | "error" | "disabled",
    detail: Record<string, unknown>,
  ): void {
    this.input.hooks?.onEvent?.(kind, detail);
  }

  private fail(message: string): void {
    this.emit("error", { stage: "speech", message });
    this.sessionFailures += 1;
    if (this.sessionFailures >= 3 && !this.disabled) {
      this.disabled = true;
      this.emit("disabled", { failures: this.sessionFailures });
      this.input.hooks?.onDisabled?.();
    }
  }

  /** Failures across the session; a success does not erase them (SPEC §9). */
  private sessionFailures = 0;

  /** Speak a stored interviewer turn; replaying the same id is Repeat. */
  async speak(eventId: string): Promise<boolean> {
    if (this.disabled) return false;
    this.stop();
    const generation = this.generation;
    this.lastEventId = eventId;
    try {
      const response = await this.fetchImpl(
        `/api/sessions/${this.input.sessionId}/speech`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            eventId,
            clientId: this.input.clientId,
          }),
        },
      );
      if (!response.ok || !response.body) {
        this.fail(`Speech failed (${String(response.status)}).`);
        return false;
      }
      const reader = response.body.getReader();
      const decoder = createPcm16Decoder();
      let cursorMs = Math.max(0, this.sink.currentTimeMs());
      let scheduledAny = false;
      for (;;) {
        if (generation !== this.generation) {
          void reader.cancel().catch(() => undefined);
          return false;
        }
        const { done, value } = await reader.read();
        if (generation !== this.generation) {
          void reader.cancel().catch(() => undefined);
          return false;
        }
        if (done) break;
        if (value.byteLength === 0) continue;
        const samples = decoder.push(value);
        if (samples.length === 0) continue;
        const atMs = Math.max(cursorMs, this.sink.currentTimeMs());
        const durationMs = this.sink.schedule(samples, atMs);
        cursorMs = atMs + durationMs;
        if (!scheduledAny) {
          scheduledAny = true;
          this.playing = true;
          this.startedAtMs = atMs;
          this.emit("audioStarted", { playedMs: 0 });
        }
      }
      if (!scheduledAny) {
        this.playing = false;
        this.emit("audioEnded", { playedMs: 0 });
        return false;
      }
      const remaining = Math.max(0, cursorMs - this.sink.currentTimeMs());
      this.timer = setTimeout(() => {
        if (generation !== this.generation) return;
        this.playing = false;
        this.timer = null;
        this.emit("audioEnded", { playedMs: remaining });
      }, remaining);
      return true;
    } catch (error) {
      if (generation !== this.generation) return false;
      this.playing = false;
      this.fail(error instanceof Error ? error.message : "Speech failed");
      return false;
    }
  }

  /** Stop playback now; returns the milliseconds actually heard. */
  stop(): number {
    this.generation += 1;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.sink.stop();
    const played = this.playing
      ? Math.max(0, this.sink.currentTimeMs() - this.startedAtMs)
      : 0;
    this.playing = false;
    return Math.round(played);
  }

  /** Release the audio context after the room unmounts. */
  dispose(): void {
    this.stop();
    this.sink.close?.();
  }
}

/** The browser sink: one AudioContext at the TTS sample rate, 24 kHz. */
export function createWebAudioSink(): MouthSink {
  if (!("AudioContext" in window)) {
    throw new Error("This browser cannot play audio.");
  }
  const context = new AudioContext({ sampleRate: 24_000 });
  void context.resume().catch(() => undefined);
  let live: AudioBufferSourceNode[] = [];
  const stopSources = () => {
    for (const source of live) {
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
    }
    live = [];
  };
  return {
    currentTimeMs: () => context.currentTime * 1000,
    schedule: (samples, atMs) => {
      if (samples.length === 0) return 0;
      const buffer = context.createBuffer(1, samples.length, 24_000);
      buffer.copyToChannel(samples, 0);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.start(Math.max(context.currentTime, atMs / 1000));
      live.push(source);
      source.onended = () => {
        live = live.filter((candidate) => candidate !== source);
      };
      return (samples.length / 24_000) * 1000;
    },
    stop: stopSources,
    close: () => {
      stopSources();
      void context.close();
    },
  };
}
