/**
 * Live mic monitor (SPEC §9). Reads the microphone through an AnalyserNode,
 * feeds the energy VAD and reports speech boundaries plus a 0..1 level for the
 * interview stage. Kept separate from Ears so the transport owns only WebRTC and
 * the monitor can attach to whichever stream a reconnect produced.
 */
import { EnergyVad, type VadConfig, type VadEvent } from "@/lib/interview/vad";

export interface MicGain {
  gain: { value: number };
  connect(node: unknown): void;
}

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
  createGain?(): MicGain;
  close(): Promise<void> | void;
}

export interface MicMonitorOptions {
  stream: MediaStream;
  config: VadConfig;
  intervalMs?: number;
  /** Test seam; production derives a power of two from the sample rate. */
  fftSize?: number;
  contextFactory?: () => MicAudioContext;
  onLevel?: (level: number) => void;
  onSpeechStarted?: () => void;
  onSpeechStopped?: () => void;
  onError?: (error: Error) => void;
}

const DEFAULT_INTERVAL_MS = 20;
/** RMS that reads as a full meter. Speech sits around 0.02–0.15. */
const LEVEL_CEILING = 0.2;
const LEVEL_QUANTUM = 0.02;
const LEVEL_INTERVAL_MS = 50;

export function levelFromRms(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 0) return 0;
  return Math.min(1, rms / LEVEL_CEILING);
}

export class MicMonitor {
  private readonly options: MicMonitorOptions;
  private vad: EnergyVad | null = null;
  private context: MicAudioContext | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastLevelAt = 0;

  constructor(options: MicMonitorOptions) {
    this.options = options;
  }

  get running(): boolean {
    return this.timer !== null;
  }

  start(): void {
    if (this.timer) return;
    const factory: () => MicAudioContext =
      this.options.contextFactory ?? (() => new AudioContext());
    const context = factory();
    const intervalMs = this.options.intervalMs ?? DEFAULT_INTERVAL_MS;
    let analyser: MicAnalyser;
    let fftSize: number;
    let blockMs: number;
    try {
      const sampleRate = Math.max(1, context.sampleRate);
      const target = Math.round((sampleRate * intervalMs) / 1000);
      fftSize =
        this.options.fftSize ?? 2 ** Math.ceil(Math.log2(Math.max(32, target)));
      blockMs = (fftSize / sampleRate) * 1000;

      const source = context.createMediaStreamSource(this.options.stream);
      analyser = context.createAnalyser();
      analyser.fftSize = fftSize;
      analyser.smoothingTimeConstant = 0;
      source.connect(analyser);
      // A zero-gain tap keeps the analyser running without sending the mic to
      // the speakers, where the interviewer's own TTS would barge in on itself.
      const mute = context.createGain?.();
      if (mute) {
        mute.gain.value = 0;
        analyser.connect(mute);
        mute.connect(context.destination);
      } else {
        analyser.connect(context.destination);
      }
      // Match the VAD frame to the analyser block so consecutive reads are
      // non-overlapping and `pending` cannot grow without bound.
      this.vad = new EnergyVad(this.options.config, { frameMs: blockMs });
    } catch (cause) {
      void context.close();
      throw cause;
    }
    this.context = context;
    const samples = new Float32Array(fftSize);
    const tickMs = Math.max(intervalMs, blockMs);
    this.timer = setInterval(() => {
      this.tick(analyser, context, samples);
    }, tickMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.vad?.reset();
    this.vad = null;
    const context = this.context;
    this.context = null;
    if (context) void context.close();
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
      const timestamp = Date.now();
      const level = levelFromRms(rms);
      const quantized = Math.round(level / LEVEL_QUANTUM) * LEVEL_QUANTUM;
      if (timestamp - this.lastLevelAt >= LEVEL_INTERVAL_MS) {
        this.lastLevelAt = timestamp;
        this.options.onLevel?.(quantized);
      }
      const events: VadEvent[] =
        this.vad?.process(samples, context.sampleRate, timestamp) ?? [];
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
