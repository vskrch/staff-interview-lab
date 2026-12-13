/**
 * Live mic monitor (SPEC §9). Reads the microphone through an AnalyserNode,
 * feeds the energy VAD and reports speech boundaries plus a 0..1 level for the
 * interview stage. Kept separate from Ears so the transport owns only WebRTC and
 * the monitor can attach to whichever stream a reconnect produced.
 */
import { EnergyVad, type VadConfig, type VadEvent } from "@/lib/interview/vad";

export interface MicAnalyser {
  fftSize: number;
  smoothingTimeConstant: number;
  getFloatTimeDomainData(array: Float32Array): void;
  connect(node: unknown): void;
}

export interface MicAudioContext {
  sampleRate: number;
  destination: AudioNode;
  createMediaStreamSource(stream: MediaStream): {
    connect(node: unknown): void;
  };
  createAnalyser(): MicAnalyser;
  close(): Promise<void> | void;
}

export interface MicMonitorOptions {
  stream: MediaStream;
  config: VadConfig;
  intervalMs?: number;
  contextFactory?: () => MicAudioContext;
  onLevel?: (level: number) => void;
  onSpeechStarted?: () => void;
  onSpeechStopped?: () => void;
  onError?: (error: Error) => void;
}

const DEFAULT_INTERVAL_MS = 20;
/** RMS that reads as a full meter. Speech sits around 0.02–0.15. */
const LEVEL_CEILING = 0.2;

export function levelFromRms(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 0) return 0;
  return Math.min(1, rms / LEVEL_CEILING);
}

export class MicMonitor {
  private readonly options: MicMonitorOptions;
  private readonly vad: EnergyVad;
  private context: MicAudioContext | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: MicMonitorOptions) {
    this.options = options;
    this.vad = new EnergyVad(options.config);
  }

  get running(): boolean {
    return this.timer !== null;
  }

  start(): void {
    if (this.timer) return;
    const factory: () => MicAudioContext =
      this.options.contextFactory ?? (() => new AudioContext());
    const context = factory();
    let analyser: MicAnalyser;
    try {
      const source = context.createMediaStreamSource(this.options.stream);
      analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0;
      source.connect(analyser);
      analyser.connect(context.destination);
    } catch (cause) {
      void context.close();
      throw cause;
    }
    this.context = context;
    const samples = new Float32Array(analyser.fftSize);
    const intervalMs = this.options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.timer = setInterval(() => {
      this.tick(analyser, context, samples);
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const context = this.context;
    this.context = null;
    if (context) void context.close();
    this.vad.reset();
  }

  private tick(
    analyser: MicAnalyser,
    context: MicAudioContext,
    samples: Float32Array,
  ): void {
    let sumSquares = 0;
    try {
      analyser.getFloatTimeDomainData(samples);
      for (const sample of samples) sumSquares += sample * sample;
      const rms = Math.sqrt(sumSquares / samples.length);
      this.options.onLevel?.(levelFromRms(rms));
      const events: VadEvent[] = this.vad.process(
        samples,
        context.sampleRate,
        Date.now(),
      );
      for (const event of events) {
        if (event.type === "speechStarted") this.options.onSpeechStarted?.();
        else this.options.onSpeechStopped?.();
      }
    } catch (cause) {
      this.stop();
      this.options.onError?.(
        cause instanceof Error ? cause : new Error(String(cause)),
      );
    }
  }
}
