/**
 * Client-side energy VAD (SPEC §9).
 *
 * `gpt-live-transcribe` has no turn detection, so speech boundaries come from an
 * RMS threshold on the mic stream. The noise floor is measured during the first
 * `calibrationMs`; the threshold is that floor times `thresholdMultiplier`,
 * clamped to `[minThreshold, maxThreshold]`. Events carry no timestamps: the
 * caller times latency when it receives them.
 *
 * No Web Audio import here; the Ears pipeline feeds frames from its own
 * AudioWorklet or ScriptProcessor.
 */

export interface VadConfig {
  minSpeechMs: number;
  hangoverMs: number;
  calibrationMs: number;
  thresholdMultiplier: number;
  minThreshold: number;
  maxThreshold: number;
}

export type VadEvent = { type: "speechStarted" } | { type: "speechStopped" };

export interface EnergyVadOptions {
  /** Analysis frame length. Defaults to 20 ms. */
  frameMs?: number;
}

const DEFAULT_FRAME_MS = 20;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export class EnergyVad {
  private readonly config: VadConfig;
  private readonly frameMs: number;

  private sampleRate = 0;
  private frameSamples = 0;
  private pending: Float32Array = new Float32Array(0);

  private isCalibrated = false;
  private calibrationFrames = 0;
  private calibrationSumSquares = 0;
  private calibrationSamples = 0;
  private currentThreshold: number;

  /** Consecutive above-threshold frames while not yet in speech. */
  private onsetFrames = 0;
  /** Consecutive below-threshold frames while in speech. */
  private hangoverFrames = 0;
  private inSpeech = false;

  constructor(config: VadConfig, options: EnergyVadOptions = {}) {
    const frameMs = options.frameMs ?? DEFAULT_FRAME_MS;
    if (!Number.isFinite(frameMs) || frameMs <= 0) {
      throw new TypeError(
        `frameMs must be a positive number, got ${String(frameMs)}`,
      );
    }
    this.config = config;
    this.frameMs = frameMs;
    this.currentThreshold = config.minThreshold;
  }

  /** Threshold in use. Equals `minThreshold` until calibration completes. */
  get threshold(): number {
    return this.currentThreshold;
  }

  get calibrated(): boolean {
    return this.isCalibrated;
  }

  /**
   * Analyze one buffer of mono float samples.
   *
   * `timestampMs` anchors the caller's stream clock; it is validated but the
   * current event shape carries no timestamps.
   */
  process(
    samples: Float32Array,
    sampleRate: number,
    timestampMs: number,
  ): VadEvent[] {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
      throw new RangeError(
        `sampleRate must be positive, got ${String(sampleRate)}`,
      );
    }
    if (!Number.isFinite(timestampMs)) {
      throw new RangeError(
        `timestampMs must be finite, got ${String(timestampMs)}`,
      );
    }
    if (samples.length === 0) return [];

    if (sampleRate !== this.sampleRate) {
      // New stream or a rate change: stale partial frames no longer line up.
      this.sampleRate = sampleRate;
      this.frameSamples = Math.max(
        1,
        Math.round((sampleRate * this.frameMs) / 1000),
      );
      this.pending = new Float32Array(0);
    }

    const combined = new Float32Array(this.pending.length + samples.length);
    combined.set(this.pending, 0);
    combined.set(samples, this.pending.length);

    const events: VadEvent[] = [];
    let offset = 0;
    while (combined.length - offset >= this.frameSamples) {
      this.processFrame(
        combined.subarray(offset, offset + this.frameSamples),
        events,
      );
      offset += this.frameSamples;
    }
    this.pending =
      offset < combined.length ? combined.slice(offset) : new Float32Array(0);

    return events;
  }

  /** Drop partial frames and speech state. The calibrated floor is kept. */
  reset(): void {
    this.pending = new Float32Array(0);
    this.onsetFrames = 0;
    this.hangoverFrames = 0;
    this.inSpeech = false;
    if (!this.isCalibrated) {
      this.calibrationFrames = 0;
      this.calibrationSumSquares = 0;
      this.calibrationSamples = 0;
      this.currentThreshold = this.config.minThreshold;
    }
  }

  private processFrame(frame: Float32Array, events: VadEvent[]): void {
    let sumSquares = 0;
    for (const sample of frame) {
      sumSquares += sample * sample;
    }
    const rms = Math.sqrt(sumSquares / frame.length);

    if (!this.isCalibrated) {
      this.calibrate(sumSquares, frame.length);
      return;
    }

    const aboveThreshold = rms >= this.currentThreshold;

    if (!this.inSpeech) {
      if (!aboveThreshold) {
        this.onsetFrames = 0;
        return;
      }
      this.onsetFrames += 1;
      if (this.onsetFrames * this.frameMs >= this.config.minSpeechMs) {
        this.inSpeech = true;
        this.onsetFrames = 0;
        this.hangoverFrames = 0;
        events.push({ type: "speechStarted" });
      }
      return;
    }

    if (aboveThreshold) {
      this.hangoverFrames = 0;
      return;
    }
    this.hangoverFrames += 1;
    if (this.hangoverFrames * this.frameMs >= this.config.hangoverMs) {
      this.inSpeech = false;
      this.onsetFrames = 0;
      this.hangoverFrames = 0;
      events.push({ type: "speechStopped" });
    }
  }

  private calibrate(sumSquares: number, sampleCount: number): void {
    this.calibrationFrames += 1;
    this.calibrationSumSquares += sumSquares;
    this.calibrationSamples += sampleCount;
    if (this.calibrationFrames * this.frameMs < this.config.calibrationMs) {
      return;
    }

    const pooledRms = Math.sqrt(
      this.calibrationSumSquares / this.calibrationSamples,
    );
    const floor = Math.max(pooledRms, this.config.minThreshold);
    this.currentThreshold = clamp(
      floor * this.config.thresholdMultiplier,
      this.config.minThreshold,
      this.config.maxThreshold,
    );
    this.isCalibrated = true;
  }
}
