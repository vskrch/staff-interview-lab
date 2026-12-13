/**
 * Ears controller (SPEC §9): connects a transcription transport, reconnects up
 * to 3 times with backoff and a fresh token, then falls back to text. The WebRTC
 * details live behind `EarsConnection` so the retry and pause logic is unit
 * testable without a browser.
 */

export interface EarsConnection {
  /** `input_audio_buffer.commit` on speechStopped. */
  commit(): void;
  close(): void;
}

export interface EarsHooks {
  connect: () => Promise<EarsConnection>;
  onTranscript?: (text: string) => void;
  onFallback?: (reason: string) => void;
  onProviderEvent?: (
    kind: "error" | "reconnect" | "fallback_to_text",
    detail: Record<string, unknown>,
  ) => void;
  maxRetries?: number;
  backoffMs?: (attempt: number) => number;
  sleep?: (ms: number) => Promise<void>;
}

const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: { echoCancellation: true, noiseSuppression: true },
};

/** Requests the mic with the SPEC §9 constraints. */
export async function requestMicrophone(
  mediaDevices:
    Pick<MediaDevices, "getUserMedia"> | undefined = typeof navigator ===
  "undefined"
    ? undefined
    : navigator.mediaDevices,
): Promise<MediaStream> {
  if (!mediaDevices) {
    throw new Error("This browser does not expose microphone capture.");
  }
  return mediaDevices.getUserMedia(MIC_CONSTRAINTS);
}

export class EarsController {
  private readonly hooks: Required<
    Pick<EarsHooks, "connect" | "maxRetries" | "backoffMs" | "sleep">
  > &
    EarsHooks;
  private connection: EarsConnection | null = null;
  private paused = false;
  private stopped = false;

  constructor(hooks: EarsHooks) {
    this.hooks = {
      ...hooks,
      maxRetries: hooks.maxRetries ?? 3,
      backoffMs: hooks.backoffMs ?? ((attempt) => 250 * 2 ** attempt),
      sleep:
        hooks.sleep ??
        ((ms) =>
          new Promise((resolve) => {
            setTimeout(resolve, ms);
          })),
    };
  }

  get connected(): boolean {
    return this.connection !== null;
  }

  async start(): Promise<void> {
    if (this.paused || this.stopped) return;
    if (this.connection) return;
    await this.connectWithRetries();
  }

  private async connectWithRetries(): Promise<void> {
    for (let attempt = 0; attempt <= this.hooks.maxRetries; attempt += 1) {
      if (this.paused || this.stopped) return;
      try {
        this.connection = await this.hooks.connect();
        return;
      } catch (error) {
        this.hooks.onProviderEvent?.("error", {
          stage: "ears",
          attempt,
          message: error instanceof Error ? error.message : String(error),
        });
        if (attempt < this.hooks.maxRetries) {
          this.hooks.onProviderEvent?.("reconnect", { attempt: attempt + 1 });
          await this.hooks.sleep(this.hooks.backoffMs(attempt));
        }
      }
    }
    this.fallback("the ears could not reconnect");
  }

  /** A transport closed unexpectedly; reconnect with a fresh token. */
  async handleDisconnect(): Promise<void> {
    if (this.paused || this.stopped) return;
    this.connection?.close();
    this.connection = null;
    await this.connectWithRetries();
  }

  speechStopped(): void {
    this.connection?.commit();
  }

  transcript(text: string): void {
    if (text.trim() === "") return;
    this.hooks.onTranscript?.(text.trim());
  }

  pause(): void {
    this.paused = true;
    this.connection?.close();
    this.connection = null;
  }

  async resume(): Promise<void> {
    if (this.stopped) return;
    this.paused = false;
    await this.start();
  }

  stop(): void {
    this.stopped = true;
    this.connection?.close();
    this.connection = null;
  }

  private fallback(reason: string): void {
    this.hooks.onProviderEvent?.("fallback_to_text", { reason });
    this.hooks.onFallback?.(reason);
  }
}

export interface MockEars {
  start(): void;
  stop(): void;
  begin(): void;
  end(): string | null;
}

/**
 * Mock ears for PROVIDER_MODE=mock: push-to-talk ends with a deterministic
 * transcript, no network, no audio stored.
 */
export function createMockEars(
  submit: (text: string) => void,
  options: { phrase?: string; failuresBeforeSuccess?: number } = {},
): MockEars {
  const phrase =
    options.phrase ?? "This is a mock spoken answer about the queue.";
  let failures = options.failuresBeforeSuccess ?? 0;
  let running = false;
  let holding = false;
  return {
    start: () => {
      running = true;
    },
    stop: () => {
      running = false;
      holding = false;
    },
    begin: () => {
      holding = running;
    },
    end: () => {
      if (!holding || !running) return null;
      holding = false;
      if (failures > 0) {
        failures -= 1;
        return null;
      }
      submit(phrase);
      return phrase;
    },
  };
}
